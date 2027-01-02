// Expressions in the words of Rust. The emitter writes an operation without looking at its
// operands, and folding brings them together: each rule here names a longer form that
// arises so, and the shorter one with the same value.

import type { BinaryOp, Expr, IfExpr } from "./ast.ts";
import { array, call, lit, method, not, ref } from "./build.ts";
import { isPath, mapParts, type Mapper, variableOf } from "./rust-walk.ts";
import { typesOperands } from "./shape-effects.ts";
import { onlyValue, present } from "./shape-value.ts";

export const polished: Mapper = (expr) => {
  const inner = mapParts(expr, polished);
  switch (inner.kind) {
    case "unary":
      return inner.op === "!" && inner.expr.kind === "unary" && inner.expr.op === "!" ? inner.expr.expr : inner;
    case "binary":
      return emptiness(inner.op, inner.left, inner.right) ?? truth(inner.op, inner.left, inner.right) ?? inner;
    case "methodCall":
      return dereferenced(inner);
    case "call":
      return sized(inner) ?? lentOperands(inner);
    case "cast":
      return wholeFloat(inner) ?? inner;
    case "if":
      return present(inner) ?? truthValue(inner) ?? inner;
    case "for":
      return uncounted({ ...inner, iter: looped(inner.iter) });
    case "ref":
      return (inner.mutable ? null : borrowedText(inner.expr)) ?? inner;
    default:
      return inner;
  }
};

/** A whole number that becomes a float is a float from the start. */
function wholeFloat({ expr, ty }: Extract<Expr, { readonly kind: "cast" }>): Expr | null {
  if (expr.kind !== "lit" || expr.lit.kind !== "int" || ty.kind !== "path") return null;
  const name = ty.path.segments[0]?.name;
  if (name === "f64" && expr.lit.value <= 2n ** 53n) return lit.f64(Number(expr.lit.value));
  return name === "f32" && expr.lit.value <= 2n ** 24n ? lit.f32(Number(expr.lit.value)) : null;
}

/** A length that is compared with nothing: the question is whether there are elements. */
function emptiness(op: BinaryOp, left: Expr, right: Expr): Expr | null {
  const length = lengthOf(left);
  if (length === null || right.kind !== "lit" || right.lit.kind !== "int") return null;
  const empty = method(length, "is_empty");
  const limit = right.lit.value;
  if (limit === 0n) {
    if (op === "==" || op === "<=") return empty;
    return op === "!=" || op === ">" ? not(empty) : null;
  }
  return limit !== 1n ? null : op === "<" ? empty : op === ">=" ? not(empty) : null;
}

/** A condition that is compared with a boolean is the condition or its negation. */
function truth(op: BinaryOp, left: Expr, right: Expr): Expr | null {
  if ((op !== "==" && op !== "!=") || right.kind !== "lit" || right.lit.kind !== "bool") return null;
  return right.lit.value === (op === "==") ? left : not(left);
}

/** The array or text whose length the expression is, in any integer type. */
function lengthOf(expr: Expr): Expr | null {
  if (expr.kind === "cast") return lengthOf(expr.expr);
  return expr.kind === "methodCall" && expr.name === "len" ? expr.receiver : null;
}

/** The methods of the integers that the output calls. Rust follows a reference to their receiver. */
const INTEGER_METHODS: ReadonlySet<string> = new Set(["wrapping_add", "wrapping_sub", "wrapping_mul", "wrapping_neg", "wrapping_shl", "wrapping_shr"]);

function dereferenced(expr: Extract<Expr, { readonly kind: "methodCall" }>): Expr {
  const { receiver, name } = expr;
  return INTEGER_METHODS.has(name) && receiver.kind === "unary" && receiver.op === "*" ? { ...expr, receiver: receiver.expr } : expr;
}

/** `Vec::with_capacity` where the count is no negative number. */
function sized(expr: Extract<Expr, { readonly kind: "call" }>): Expr | null {
  const [count] = expr.args;
  if (count === undefined || !isPath(expr.callee, "microts", "seq", "with_capacity")) return null;
  if (count.kind === "lit" && count.lit.kind === "int") return count.lit.value === 0n ? call("Vec::new") : call("Vec::with_capacity", lit.int(count.lit.value));
  return count.kind === "cast" && lengthOf(count) !== null ? call("Vec::with_capacity", count.expr) : null;
}

/** The functions of the runtime that are lent an array as a slice, with the positions of the operands. */
const LENT_SLICES: Readonly<Record<string, readonly number[]>> = {
  join: [0], flat: [0], slice: [0], concat: [0, 1], includes: [0], index_of: [0], last_index_of: [0], copy_range: [2], copy_rect: [3],
};

/** An operand that a function with declared types is lent: an array needs no allocation, and Rust follows a box. */
function lentOperands(expr: Extract<Expr, { readonly kind: "call" }>): Expr {
  const isDeclared = typesOperands(expr.callee) === true;
  const name = expr.callee.kind === "path" ? (expr.callee.path.segments.at(-1)?.name ?? "") : "";
  const slices = isPath(expr.callee, "microts", "seq", name) ? (LENT_SLICES[name] ?? []) : [];
  if (!isDeclared && slices.length === 0) return expr;
  let isChanged = false;
  const args = expr.args.map((arg, i) => {
    if (arg.kind !== "ref") return arg;
    const elems = !arg.mutable && (isDeclared || slices.includes(i)) ? elementsOf(arg.expr) : null;
    const boxed = isDeclared && arg.expr.kind === "unary" && arg.expr.op === "*" && arg.expr.expr.kind === "field" ? arg.expr.expr : null;
    if (elems === null && boxed === null) return arg;
    isChanged = true;
    return elems !== null ? ref(array(...elems)) : boxed !== null ? { ...arg, expr: boxed } : arg;
  });
  return isChanged ? { ...expr, args } : expr;
}

/** A loop that does not use the positions does not count them. */
function uncounted(expr: Extract<Expr, { readonly kind: "for" }>): Expr {
  const { pat, iter } = expr;
  if (pat.kind !== "tuple" || iter.kind !== "methodCall" || iter.name !== "enumerate") return expr;
  const [position, item] = pat.elems;
  return position?.kind === "wildcard" && item !== undefined ? { ...expr, pat: item, iter: iter.receiver } : expr;
}

/** A loop takes the elements of an array literal, or looks at them, where they are. */
function looped(iter: Expr): Expr {
  const elements = withoutVec(iter);
  return elements.kind === "methodCall" && elements.name === "into_iter" && elements.receiver.kind === "array" ? elements.receiver : elements;
}

function withoutVec(iter: Expr): Expr {
  if (iter.kind === "methodCall") {
    const receiver = withoutVec(iter.receiver);
    const isCopied = iter.name === "copied" && receiver.kind === "methodCall" && receiver.name === "iter" && receiver.receiver.kind === "array";
    return isCopied ? method(receiver.receiver, "into_iter") : receiver === iter.receiver ? iter : { ...iter, receiver };
  }
  const elems = elementsOf(iter);
  return elems === null || elems.length === 0 ? iter : array(...elems);
}

/** `if test { true } else { false }` */
function truthValue({ cond, then, orElse }: IfExpr): Expr | null {
  if (cond.kind === "letCond" || orElse?.kind !== "block") return null;
  const given = onlyValue(then);
  const other = onlyValue(orElse);
  if (given?.kind !== "lit" || given.lit.kind !== "bool" || other?.kind !== "lit" || other.lit.kind !== "bool" || given.lit.value === other.lit.value) return null;
  return given.lit.value ? cond : not(cond);
}

function elementsOf(expr: Expr): readonly Expr[] | null {
  if (expr.kind !== "macro" || variableOf({ kind: "path", path: expr.path }) !== "vec" || expr.body.kind !== "args") return null;
  return expr.body.args.flatMap((arg) => (arg.kind === "expr" ? [arg.expr] : []));
}

/** The text of a literal is there without a `String`. */
function borrowedText(expr: Expr): Expr | null {
  if (expr.kind !== "call" || expr.callee.kind !== "path") return null;
  if (isPath(expr.callee, "String", "new")) return lit.str("");
  const [text] = expr.args;
  return isPath(expr.callee, "String", "from") && text?.kind === "lit" ? text : null;
}
