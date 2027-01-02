// Generic functions: their signatures, the types their bodies work with, and their instances
// at the types of the program.

import type { Callable, Context, Generic, Param } from "./context.ts";
import { type Expr, expr } from "./tree.ts";
import { arrayOf, F64, I32, instanceOf, optionOf, STR, substitute, text, type Ty, UNIT } from "./types.ts";

export const T: Ty = { kind: "var", name: "T" };
const K: Ty = { kind: "var", name: "K" };

const fn = (params: readonly Ty[], ret: Ty): Ty => ({ kind: "fn", params, ret });

/** The types that are made of a type parameter. */
const typesWith = (ty: Ty): readonly (readonly [Ty, number])[] => [[ty, 8], [arrayOf(ty), 6], [optionOf(ty), 2], [instanceOf("Box", ty), 3]];

export function genericSignature(cx: Context, order: number): Generic {
  const { choices } = cx;
  const vars = choices.chance(35) ? [T, K] : [T];
  const first = vars.at(-1) ?? T;
  const param = (ty: Ty, prefix: string): Param => ({ name: cx.name(prefix), ty, form: "plain" });
  // Nothing in the body makes a value of a type parameter, so an argument has one.
  const params = vars.map((ty) => param(ty, "x"));
  const others: readonly (readonly [Ty, number])[] = [[arrayOf(T), 6], [T, 2], [optionOf(T), 1], [instanceOf("Box", T), 3], [fn([T], first), 3], [I32, 2], [cx.poolType(), 2]];
  for (let i = choices.between(1, 2); i > 0; i--) params.push(param(choices.weighted(others), "a"));
  const ret = choices.weighted([[first, 5], [arrayOf(first), 4], [T, 2], [instanceOf("Box", T), 2], [I32, 3], [UNIT, 3], [optionOf(T), 1]]);
  const names = vars.map(text);
  return { name: cx.name("gen"), typeArguments: `<${names.join(", ")}>`, receiver: null, params, ret, recursive: false, isFactory: false, order, vars: names };
}

export const isGeneric = (callable: Callable): callable is Generic => "vars" in callable;

/** A type for a type parameter: one with names that can be shared, or a scalar. */
export function typeArgument(cx: Context): Ty {
  const objects = cx.pool.filter(([ty]) => ty.kind !== "option" && ty.kind !== "fn");
  return cx.choices.chance(40) ? cx.choices.pick([I32, STR, F64]) : cx.choices.weighted(objects);
}

/** The function at the types `args`. */
export function instanceFor({ vars, params, ret, ...rest }: Generic, args: readonly Ty[]): Callable {
  const byName = new Map(vars.map((name, i) => [name, args[i] ?? I32]));
  return {
    ...rest,
    typeArguments: `<${args.map(text).join(", ")}>`,
    params: params.map((param) => ({ ...param, ty: substitute(param.ty, byName) })),
    ret: substitute(ret, byName),
  };
}

/** What the body of the function names: its type parameters, and the earlier generic functions at them. */
export function scopeOf(cx: Context, { vars, params, order }: Generic) {
  const types = vars.map((name): Ty => ({ kind: "var", name }));
  const earlier = cx.generics.filter((generic) => generic.order < order);
  const seeds = new Map<string, Expr>();
  for (const { name, ty } of params) if (ty.kind === "var" && !seeds.has(ty.name)) seeds.set(ty.name, expr(text(ty), name));
  return {
    pool: types.flatMap(typesWith),
    fnTypes: [fn([T], types.at(-1) ?? T)],
    callables: earlier.map((generic) => instanceFor(generic, generic.vars.map((_, i) => types[i] ?? T))),
    seeds,
  };
}
