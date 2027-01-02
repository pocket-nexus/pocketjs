import { unreachable } from "../../support/assert.ts";
import type { BinaryOp, Expr } from "./ast.ts";

/** Binding strength of Rust's operators, weakest first (Reference, "Expression precedence"). */
export const Prec = {
  /** `return`, `break`, closures: they extend as far right as possible. */
  lowest: 0,
  assign: 1,
  range: 2,
  or: 3,
  and: 4,
  compare: 5,
  bitOr: 6,
  bitXor: 7,
  bitAnd: 8,
  shift: 9,
  sum: 10,
  product: 11,
  cast: 12,
  unary: 13,
  postfix: 14,
  atom: 15,
} as const;
export type Prec = (typeof Prec)[keyof typeof Prec];

/** The levels that binary operators occupy. */
export type BinaryPrec = Exclude<
  Prec,
  | typeof Prec.lowest
  | typeof Prec.assign
  | typeof Prec.range
  | typeof Prec.cast
  | typeof Prec.unary
  | typeof Prec.postfix
  | typeof Prec.atom
>;

export function binaryPrec(op: BinaryOp): BinaryPrec {
  switch (op) {
    case "*":
    case "/":
    case "%":
      return Prec.product;
    case "+":
    case "-":
      return Prec.sum;
    case "<<":
    case ">>":
      return Prec.shift;
    case "&":
      return Prec.bitAnd;
    case "^":
      return Prec.bitXor;
    case "|":
      return Prec.bitOr;
    case "==":
    case "!=":
    case "<":
    case ">":
    case "<=":
    case ">=":
      return Prec.compare;
    case "&&":
      return Prec.and;
    case "||":
      return Prec.or;
    default:
      return unreachable(op, "binary operator");
  }
}

/** The level above a binary operator's: its right operand may not be of the same level. */
export function tighterThan(prec: BinaryPrec): Prec {
  switch (prec) {
    case Prec.or:
      return Prec.and;
    case Prec.and:
      return Prec.compare;
    case Prec.compare:
      return Prec.bitOr;
    case Prec.bitOr:
      return Prec.bitXor;
    case Prec.bitXor:
      return Prec.bitAnd;
    case Prec.bitAnd:
      return Prec.shift;
    case Prec.shift:
      return Prec.sum;
    case Prec.sum:
      return Prec.product;
    case Prec.product:
      return Prec.cast;
    default:
      return unreachable(prec, "binary precedence");
  }
}

export function exprPrec(expr: Expr): Prec {
  switch (expr.kind) {
    case "break":
    case "continue":
    case "return":
    case "closure":
      return Prec.lowest;
    case "assign":
      return Prec.assign;
    case "range":
      return Prec.range;
    case "binary":
      return binaryPrec(expr.op);
    case "cast":
      return Prec.cast;
    case "unary":
    case "ref":
      return Prec.unary;
    case "field":
    case "tupleField":
    case "index":
    case "call":
    case "methodCall":
    case "try":
      return Prec.postfix;
    case "lit":
    case "text":
    case "path":
    case "macro":
    case "struct":
    case "tuple":
    case "array":
    case "repeat":
    case "block":
    case "unsafe":
    case "if":
    case "match":
    case "loop":
    case "while":
    case "for":
      return Prec.atom;
    default:
      return unreachable(expr, "expression");
  }
}

/**
 * Whether the expression ends a statement by itself, so that an operator after it starts
 * a new statement. A following `.` or `?` still continues the expression.
 */
export function isBlockLike(expr: Expr): boolean {
  switch (expr.kind) {
    case "block":
    case "unsafe":
    case "if":
    case "match":
    case "loop":
    case "while":
    case "for":
      return true;
    case "macro":
      return expr.delimiter === "brace";
    case "lit":
    case "text":
    case "path":
    case "unary":
    case "binary":
    case "assign":
    case "ref":
    case "cast":
    case "field":
    case "tupleField":
    case "index":
    case "call":
    case "methodCall":
    case "try":
    case "struct":
    case "tuple":
    case "array":
    case "repeat":
    case "range":
    case "break":
    case "continue":
    case "return":
    case "closure":
      return false;
    default:
      return unreachable(expr, "expression");
  }
}

export interface LeftOperand {
  readonly expr: Expr;
  /** The operand is parenthesised wherever the whole expression stands. */
  readonly parens: boolean;
}

/** The operand the expression starts with, or null when it starts with a token of its own. */
export function leftOperand(expr: Expr): LeftOperand | null {
  switch (expr.kind) {
    case "binary": {
      const prec = binaryPrec(expr.op);
      // Comparisons do not associate: `a < b < c` is an error.
      return beforeOperator(expr.left, prec === Prec.compare ? tighterThan(prec) : prec);
    }
    case "assign":
      // `..a = b` is an error, although `=` binds weaker than `..`.
      return beforeOperator(expr.place, Prec.or);
    case "cast":
      return beforeOperator(expr.expr, Prec.cast);
    case "range":
      return expr.lo === null ? null : beforeOperator(expr.lo, Prec.or);
    case "call": {
      const callee = beforeOperator(expr.callee, Prec.postfix);
      // `a.f(x)` calls a method; calling the value of a named field needs parentheses.
      return expr.callee.kind === "field" ? { ...callee, parens: true } : callee;
    }
    case "index":
      return beforeOperator(expr.object, Prec.postfix);
    case "tupleField": {
      const object = beforeDot(expr.object);
      // `1.0` is a float.
      return isBareInt(expr.object) ? { ...object, parens: true } : object;
    }
    case "field":
      return beforeDot(expr.object);
    case "methodCall":
      return beforeDot(expr.receiver);
    case "try":
      return beforeDot(expr.expr);
    case "lit":
    case "text":
    case "path":
    case "unary":
    case "ref":
    case "macro":
    case "struct":
    case "tuple":
    case "array":
    case "repeat":
    case "block":
    case "unsafe":
    case "if":
    case "match":
    case "loop":
    case "while":
    case "for":
    case "break":
    case "continue":
    case "return":
    case "closure":
      return null;
    default:
      return unreachable(expr, "expression");
  }
}

/**
 * An operand with an operator to its right. A block-like expression there would end the
 * statement it starts, so it is parenthesised wherever it stands.
 */
function beforeOperator(expr: Expr, min: Prec): LeftOperand {
  return { expr, parens: isBlockLike(expr) || exprPrec(expr) < min };
}

/** An operand of `.` or `?`, which also continue a block-like expression. */
function beforeDot(expr: Expr): LeftOperand {
  return { expr, parens: exprPrec(expr) < Prec.postfix };
}

function isBareInt(expr: Expr): boolean {
  return expr.kind === "lit" && expr.lit.kind === "int" && expr.lit.suffix === null;
}

/** The innermost expression whose first token is the first token of `expr`. */
export function leadingExpr(expr: Expr): Expr {
  let leading = expr;
  for (let left = leftOperand(leading); left !== null && !left.parens; left = leftOperand(leading)) {
    leading = left.expr;
  }
  return leading;
}
