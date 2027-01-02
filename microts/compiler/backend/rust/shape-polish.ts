// Expressions in the words of Rust. The emitter writes an operation without looking at its
// operands, and folding brings them together: each rule here names a longer form that
// arises so, and the shorter one with the same value.

import type { BinaryOp, Expr, IfExpr, RefExpr } from "./ast.ts";
import { array, binary, call, lit, not, ref } from "./build.ts";
import { RUNTIME } from "./runtime-abi.ts";
import { isMethod, method, type RustMethod } from "./rust-methods.ts";
import { isCallOf, isPath, mapParts, type Mapper, variableOf } from "./rust-walk.ts";
import { type BodyFacts, carried, typesOperands } from "./shape-effects.ts";
import { isPlace } from "./shape-place.ts";
import { appended, flattened } from "./shape-text.ts";
import { onlyValue, present, testOf } from "./shape-value.ts";
import { literal, onKnownText, ownedLiteral } from "./text-forms.ts";

export function polish(facts: BodyFacts): Mapper {
  const polished: Mapper = (expr) => carried(facts, expr, inWords(facts, expr, mapParts(expr, polished)));
  return polished;
}

/** `expr` is `inner` before its parts were written anew. */
function inWords(facts: BodyFacts, expr: Expr, inner: Expr): Expr {
  switch (inner.kind) {
    case "unary":
      return inner.op === "!" && inner.expr.kind === "unary" && inner.expr.op === "!" ? inner.expr.expr : inner;
    case "binary":
      return emptiness(inner.op, inner.left, inner.right) ?? order(inner.op, inner.left, inner.right) ?? inner;
    case "methodCall":
      return dereferenced(inner);
    case "assign":
      return appended(facts, inner) ?? inner;
    case "call":
      return onKnownText(inner) ?? sized(inner) ?? inserted(inner) ?? flattened(facts, inner) ?? lentOperands(inner);
    case "cast":
      return wholeFloat(inner) ?? inner;
    case "if":
      return present(inner) ?? truthValue(inner) ?? nested(inner) ?? inner;
    case "for":
      return uncounted({ ...inner, iter: looped(inner.iter) });
    case "ref":
      // Folding decided that a value is lent here. A place in its stead would be borrowed.
      if (expr.kind === "ref" && isPlace(inner.expr) && !isPlace(expr.expr)) return expr;
      return borrowedText(inner) ?? inner;
    // No rule is about another kind.
    default:
      return inner;
  }
}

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

const ORDER: Partial<Record<BinaryOp, RustMethod>> = { "==": "is_eq", "!=": "is_ne", "<": "is_lt", "<=": "is_le", ">": "is_gt", ">=": "is_ge" };

/** The number an order of two texts stands for is compared with zero: the order answers that itself. */
function order(op: BinaryOp, left: Expr, right: Expr): Expr | null {
  if (left.kind !== "cast" || !isCallOf(left.expr, RUNTIME.compareText)) return null;
  const name = ORDER[op];
  return name !== undefined && right.kind === "lit" && right.lit.kind === "int" && right.lit.value === 0n ? method(left.expr, name) : null;
}

/** The types of 8 and 16 bits do not hold every length. */
const NARROW: ReadonlySet<string> = new Set(["i8", "u8", "i16", "u16"]);

/** The array or text whose length the expression is, in a type that holds it. */
function lengthOf(expr: Expr): Expr | null {
  if (expr.kind === "cast") return expr.ty.kind === "path" && !NARROW.has(expr.ty.path.segments[0]?.name ?? "") ? lengthOf(expr.expr) : null;
  return isMethod(expr, "len") ? expr.receiver : null;
}

/** The methods of the integers that the output calls. Rust follows a reference to their receiver. */
const INTEGER_METHODS: readonly RustMethod[] = ["wrapping_add", "wrapping_sub", "wrapping_mul", "wrapping_neg", "wrapping_shl", "wrapping_shr"];

function dereferenced(expr: Extract<Expr, { readonly kind: "methodCall" }>): Expr {
  const { receiver } = expr;
  return isMethod(expr, ...INTEGER_METHODS) && receiver.kind === "unary" && receiver.op === "*" ? { ...expr, receiver: receiver.expr } : expr;
}

/** `Vec::with_capacity` where the count is no negative number. */
function sized(expr: Extract<Expr, { readonly kind: "call" }>): Expr | null {
  const [count] = expr.args;
  if (count === undefined || !isPath(expr.callee, "microts", "seq", "with_capacity")) return null;
  if (count.kind === "lit" && count.lit.kind === "int") return count.lit.value === 0n ? call("Vec::new") : call("Vec::with_capacity", lit.int(count.lit.value));
  const counted = lengthOf(count);
  return counted === null ? null : call("Vec::with_capacity", method(counted, "len"));
}

/** The items `splice` puts in are an array without a `Vec`, and one item alone is given as it is. */
function inserted(expr: Extract<Expr, { readonly kind: "call" }>): Expr | null {
  const isReplace = isCallOf(expr, RUNTIME.replaceRange);
  if (!isReplace && !isCallOf(expr, RUNTIME.splice)) return null;
  const [target, start, count, items] = expr.args;
  const elems = items === undefined ? null : elementsOf(items);
  const [only, ...more] = elems ?? [];
  if (target === undefined || start === undefined || count === undefined || elems === null || only === undefined) return null;
  const isInsertion = count.kind === "lit" && count.lit.kind === "int" && count.lit.value === 0n;
  if (isReplace && isInsertion && more.length === 0) return call(RUNTIME.putAt, target, start, withoutSuffix(only));
  return { ...expr, args: [target, start, count, array(elems)] };
}

/** A number in a position that has the type of the elements it joins. */
export function withoutSuffix(expr: Expr): Expr {
  if (expr.kind === "unary" && expr.op === "-") return { ...expr, expr: withoutSuffix(expr.expr) };
  return expr.kind === "lit" && (expr.lit.kind === "int" || expr.lit.kind === "float") ? { ...expr, lit: { ...expr.lit, suffix: null } } : expr;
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
    return elems !== null ? ref(array(elems)) : boxed !== null ? { ...arg, expr: boxed } : arg;
  });
  return isChanged ? { ...expr, args } : expr;
}

/** A loop that does not use the positions does not count them. */
function uncounted(expr: Extract<Expr, { readonly kind: "for" }>): Expr {
  const { pat, iter } = expr;
  if (pat.kind !== "tuple" || !isMethod(iter, "enumerate")) return expr;
  const [position, item] = pat.elems;
  return position?.kind === "wildcard" && item !== undefined ? { ...expr, pat: item, iter: iter.receiver } : expr;
}

/** A loop takes the elements of an array literal, or looks at them, where they are. */
function looped(iter: Expr): Expr {
  const elements = withoutVec(iter);
  return isMethod(elements, "into_iter") && elements.receiver.kind === "array" ? elements.receiver : elements;
}

function withoutVec(iter: Expr): Expr {
  if (iter.kind === "methodCall") {
    const receiver = withoutVec(iter.receiver);
    const isCopied = isMethod(iter, "copied") && isMethod(receiver, "iter") && receiver.receiver.kind === "array";
    return isCopied ? method(receiver.receiver, "into_iter") : receiver === iter.receiver ? iter : { ...iter, receiver };
  }
  const elems = elementsOf(iter);
  return elems === null || elems.length === 0 ? iter : array(elems);
}

/** `if test { true } else { false }` */
function truthValue({ cond, then, orElse }: IfExpr): Expr | null {
  if (orElse?.kind !== "block") return null;
  const given = onlyValue(then);
  const other = onlyValue(orElse);
  if (given?.kind !== "lit" || given.lit.kind !== "bool" || other?.kind !== "lit" || other.lit.kind !== "bool" || given.lit.value === other.lit.value) return null;
  const test = testOf(cond);
  return test && (given.lit.value ? test : not(test));
}

/** An `if` that holds another one alone, where neither has an `else`, asks both conditions. */
function nested({ cond, then, orElse }: IfExpr): Expr | null {
  const [only] = then.stmts;
  const inner = then.stmts.length === 0 ? then.tail : then.stmts.length === 1 && then.tail === null && only?.kind === "expr" ? only.expr : null;
  if (orElse !== null || then.label !== null || inner?.kind !== "if" || inner.orElse !== null || cond.kind === "letCond" || inner.cond.kind === "letCond") return null;
  return { ...inner, cond: binary(cond, "&&", inner.cond) };
}

/** The elements of a `vec!` literal. */
export function elementsOf(expr: Expr): readonly Expr[] | null {
  if (expr.kind !== "macro" || variableOf({ kind: "path", path: expr.path }) !== "vec" || expr.body.kind !== "args") return null;
  return expr.body.args.flatMap((arg) => (arg.kind === "expr" ? [arg.expr] : []));
}

/** A text of the program that is lent is there without an owned one. */
function borrowedText({ mutable, expr, gives }: RefExpr): Expr | null {
  const text = mutable ? null : ownedLiteral(expr);
  return text === null ? null : literal(text, gives === "value" ? "given" : "lent");
}
