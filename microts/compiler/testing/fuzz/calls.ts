// Calls of the functions and methods of the program.

import type { Callable, Context, Param } from "./context.ts";
import { fresh, value } from "./exprs.ts";
import { orderedOperand } from "./order.ts";
import { place } from "./places.ts";
import { type Expr, expr, type Item, item, list } from "./tree.ts";
import { isAggregate, text, type Ty } from "./types.ts";

/** What an expression here can call: a function before the one that is generated, so that every call ends. */
export function callsYielding(cx: Context, accepts: (ret: Ty) => boolean): readonly Callable[] {
  if (cx.isDeep) return [];
  return cx.callables.filter(({ order, ret }) => order < cx.order && accepts(ret));
}

/** The tag of a parameter and of its arguments. */
export const paramTag = ({ name, receiver }: Callable, param: string): string => `param:${receiver ?? ""}.${name}.${param}`;

/** `depth`: the expression of the depth argument of a recursive function. */
export function callOf(cx: Context, callable: Callable, nesting: number, depth?: string): Expr {
  const { choices } = cx;
  const receiver = callable.receiver === null ? [] : [receiverOf(cx, callable.receiver, nesting), "."];
  const args = argumentsFor(cx, callable, nesting);
  if (callable.recursive) args.push(item(paramTag(callable, "d"), depth ?? String(choices.between(1, 3))));
  return expr(text(callable.ret), ...receiver, callable.name, callable.typeArguments, "(", list(args), ")");
}

function receiverOf(cx: Context, name: string, nesting: number): Expr {
  const ty: Ty = { kind: "class", name };
  return place(cx, ty)?.expr ?? fresh(cx, ty, nesting + 1);
}

function argumentsFor(cx: Context, callable: Callable, nesting: number): Item[] {
  const { choices, profile } = cx;
  const places = new Map<string, Expr>();
  const argument = (param: Param): Expr => {
    if (param.ty.kind === "i32" && choices.chance(profile.orderPercent)) {
      const ordered = orderedOperand(cx);
      if (ordered !== null) return ordered;
    }
    if (param.ty.kind === "i32" && choices.chance(profile.positionPercent)) {
      // A position, or one that the evaluation of the argument changes.
      const counter = cx.counter();
      if (counter !== null) return choices.chance(40) ? expr("i32", choices.pick(["++", "--"]), counter.expr) : counter.expr;
      return expr("i32", String(choices.below(2)));
    }
    const key = text(param.ty);
    const earlier = places.get(key);
    if (earlier !== undefined && choices.chance(profile.sameArgumentPercent)) return earlier;
    // A callee can write its parameters, so a place is the common argument.
    const found = isAggregate(param.ty) && choices.chance(65) ? place(cx, param.ty) : null;
    if (found === null) return value(cx, param.ty, nesting + 1);
    places.set(key, found.expr);
    return found.expr;
  };
  const { params } = callable;
  // The last parameters with a default can be left out.
  const last = params.at(-1);
  const count = last !== undefined && last.form !== "plain" && !callable.recursive && choices.chance(40) ? params.length - 1 : params.length;
  return params.slice(0, count).map((param) => item(paramTag(callable, param.name), argument(param)));
}

/** A call of a function value. Null: the program has no such value here. */
export function callValue(cx: Context, accepts: (ret: Ty) => boolean, nesting: number): Expr | null {
  const { choices, fnTypes } = cx;
  const matching = fnTypes.filter((ty) => ty.kind === "fn" && accepts(ty.ret));
  if (matching.length === 0 || cx.isDeep) return null;
  const ty = choices.pick(matching);
  if (ty.kind !== "fn") return null;
  const callee = place(cx, ty);
  if (callee === null) return null;
  const args = ty.params.map((param) => item(null, value(cx, param, nesting + 1)));
  return expr(text(ty.ret), callee.expr, "(", list(args), ")");
}
