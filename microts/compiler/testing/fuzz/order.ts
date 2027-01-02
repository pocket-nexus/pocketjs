// Expressions and statements in which one operand writes what another one reads: the operands
// of an operator, the arguments of a call, the parts of a literal and of a template, and both
// sides of an assignment. JavaScript evaluates them from the left, and each read gives the
// value of its moment.

import { type Context, MOST_NESTING } from "./context.ts";
import { fresh } from "./exprs.ts";
import { assign, place, type Place } from "./places.ts";
import { block, type Expr, expr, exprs, type Stmt, stmt } from "./tree.ts";
import { arrayOf, I32, isAggregate, type Ty } from "./types.ts";

/** A call that writes a place, and that place. */
export interface Effect {
  /** An integer: the place, or a part of it. */
  readonly read: Expr;
  /** An integer. */
  readonly call: Expr;
  /** The place the call replaces. */
  readonly target: Place;
}

interface Pair {
  readonly read: Expr;
  /** An integer expression that changes what `read` gives. */
  readonly write: Expr;
  /** An integer place that is assigned, which the read has a part of. */
  readonly target: Expr | null;
}

/** A read and a write of one place: by a function, or by the expression itself. */
function pair(cx: Context): Pair | null {
  const { choices, effects } = cx;
  const counters = cx.visible().filter(({ ty, assignable }) => ty.kind === "i32" && assignable);
  if (effects.length > 0 && (counters.length === 0 || choices.chance(65))) {
    const { read, call, target } = choices.pick(effects);
    return { read, write: call, target: target.ty.kind === "i32" ? target.expr : read.ty === "i32" && isPlace(read) ? read : null };
  }
  if (counters.length === 0) return null;
  const { expr: counter } = choices.pick(counters);
  const k = String(choices.between(1, 9));
  const write = choices.pick([
    expr("i32", counter, "++"), expr("i32", counter, "--"), expr("i32", "++", counter), expr("i32", "--", counter),
    expr("i32", "(", counter, " = ", k, ")"), expr("i32", "(", counter, " += ", k, ")"), expr("i32", "(", counter, " = (", counter, ` * 2 + ${k}) % 97)`),
  ]);
  return { read: counter, write, target: counter };
}

/** A read or a write for an argument: two arguments of a call are then likely to be one of each. */
export function orderedOperand(cx: Context): Expr | null {
  const found = pair(cx);
  if (found === null) return null;
  return cx.choices.chance(50) ? found.read : found.write;
}

/** The length of an array is not assigned. */
const isPlace = (read: Expr): boolean => read.parts.at(-1) !== ".length";

export function orderedInt(cx: Context): Expr | null {
  const { choices } = cx;
  const found = pair(cx);
  if (found === null) return null;
  const { read, write } = found;
  const op = choices.pick([" + ", " - ", " * "]);
  switch (choices.below(9)) {
    case 0:
    case 1:
    case 2:
      return expr("i32", "(", read, op, write, ") % 97");
    case 3:
      return expr("i32", "(", write, op, read, ") % 97");
    case 4:
      return expr("i32", "(", read, op, write, " + ", read, ") % 97");
    case 5:
      return expr("i32", `Math.${choices.pick(["max", "min"])}(`, read, ", ", write, ", ", read, ")");
    case 6:
      return expr("i32", "(", read, choices.pick([" < ", " >= "]), write, " ? ", read, ` : ${choices.between(1, 9)})`);
    case 7:
      return expr("i32", "[", exprs([read, write, read]), `][${choices.pick(["0", "1", "2"])}]!`);
    default:
      // The call runs when the left side is true.
      return expr("i32", "(", read, ` > ${choices.below(5)} && `, write, ` > ${choices.below(5)} ? `, read, " : 1)");
  }
}

export function orderedText(cx: Context): Expr | null {
  const found = pair(cx);
  if (found === null) return null;
  const { read, write } = found;
  switch (cx.choices.below(3)) {
    case 0:
      return expr("string", "`${", read, "},${", write, "},${", read, "}`");
    case 1:
      return expr("string", "(String(", read, ") + ", write, " + \"/\" + ", read, ")");
    default:
      return expr("string", "[", exprs([read, write, read]), '].join("")');
  }
}

/** A statement whose target or value is read before, and written by, another part of it. */
export function orderedStatement(cx: Context): Stmt[] | null {
  const { choices } = cx;
  const found = pair(cx);
  if (found === null) return null;
  const { read, write, target } = found;
  if (target !== null && choices.chance(65)) {
    switch (choices.below(5)) {
      case 0:
        return [stmt(target, " = (", read, " * 2 + ", write, ") % 97;")];
      case 1:
        return [stmt(target, " = ", write, ";")];
      default:
        // In a loop a product that is multiplied again, and a number that is added to itself, leave the range of the type.
        return [stmt(target, choices.pick([" += ", " += ", " -= ", " *= "]), write, ";"), stmt(target, " %= 97;")];
    }
  }
  // The index is known before the value is.
  const array = choices.chance(50) ? place(cx, arrayOf(I32)) : null;
  if (array !== null) {
    const at = expr("i32", "Math.abs(", read, ") % 2");
    return [choices.chance(50) ? stmt(array.expr, "[", at, "] = ", write, ";") : stmt(array.expr, "[", at, "]! += ", write, ";")];
  }
  const name = cx.name("ns");
  const ty = arrayOf(I32);
  cx.declare(name, ty);
  return [stmt(`const ${name}: i32[] = [`, exprs([read, write, read]), "];")];
}

/**
 * Functions of the module that write its state and give a number. They call nothing, so every
 * function can call them.
 */
export function effectFunctions(cx: Context, count: number): Stmt[] {
  const out: Stmt[] = [];
  for (let i = 0; i < count; i++) {
    const found = i === 0 ? null : writable(cx);
    const { target, read, declaration } = found ?? counter(cx);
    if (declaration !== null) out.push(declaration);
    const name = cx.name("w");
    const isNumber = target.ty.kind === "i32";
    const next = isNumber ? expr("i32", "(", read, ` * ${cx.choices.between(2, 4)} + 1) % 97`) : cx.inFunction(null, () => fresh(cx, target.ty, MOST_NESTING));
    const result = cx.choices.chance(50) ? read : expr("i32", String(cx.choices.between(1, 9)));
    out.push(stmt(`function ${name}(): i32 `, block([assign(target, next), stmt("return ", result, ";")])));
    cx.effects = [...cx.effects, { read, call: expr("i32", `${name}()`), target }];
  }
  return out;
}

interface Written {
  readonly target: Place;
  readonly read: Expr;
  readonly declaration: Stmt | null;
}

/** A variable of the module for one function. */
function counter(cx: Context): Written {
  const name = cx.name("c");
  const { expr: variable } = cx.declare(name, I32, { assignable: true });
  const target: Place = { expr: variable, ty: I32, path: name, variable: null, element: null };
  return { target, read: variable, declaration: stmt(`let ${name}: i32 = ${cx.choices.between(1, 5)};`) };
}

/** A place of the state of the module with a number inside. */
function writable(cx: Context): Written | null {
  const { choices, universe } = cx;
  const types: readonly Ty[] = [I32, I32, ...cx.pool.map(([ty]) => ty).filter((ty) => isAggregate(ty) && ty.kind !== "option" && ty.kind !== "fn")];
  const ty = choices.pick(types);
  const target = place(cx, ty, true);
  if (target === null) return null;
  const field = universe.fields(ty).find((one) => one.ty.kind === "i32");
  const read = ty.kind === "i32" ? target.expr : field !== undefined ? expr("i32", target.expr, `.${field.name}`) : ty.kind === "array" ? expr("i32", target.expr, ".length") : null;
  return read === null ? null : { target, read, declaration: null };
}

