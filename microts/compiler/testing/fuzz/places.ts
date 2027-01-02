// Places: a variable, or a part of one, or a part of the result of a call.

import { unreachable } from "../../support/assert.ts";
import { callOf, callsYielding } from "./calls.ts";
import type { Context, Variable } from "./context.ts";
import { bool } from "./exprs.ts";
import { type Expr, expr, type Stmt, stmt, variant } from "./tree.ts";
import { costOf, I32, isAggregate, isSame, type Step, text, type Ty } from "./types.ts";

export interface Place {
  readonly expr: Expr;
  readonly ty: Ty;
  /** The text TypeScript compares places by. Null: TypeScript does not narrow the place. */
  readonly path: string | null;
  /** The variable when the place is a whole variable. */
  readonly variable: Variable | null;
  /** The array and the index when the last step selects an element. */
  readonly element: { readonly array: Expr; readonly index: Expr } | null;
}

const MOST_STEPS = 4;

/** `x!`. On the guest the operator checks, as native code does. */
export const present = (ty: Ty, value: Expr): Expr => expr(text(ty), variant("", "$some("), value, variant("!", ")"));

/** A place of the type. `target`: the place is assigned. Null: there is none. */
export function place(cx: Context, ty: Ty, target = false): Place | null {
  for (let attempt = 0; attempt < 3; attempt++) {
    const found = walk(cx, ty, target);
    if (found !== null && !isForbidden(cx, found, target)) return found;
  }
  return null;
}

function isForbidden(cx: Context, { variable, path, ty }: Place, target: boolean): boolean {
  if (path === null) return false;
  if (target) return (variable !== null && !variable.assignable) || cx.isPinned(path);
  // A narrowed union has a smaller type than the one its name is declared with.
  return ty.kind === "union" && cx.isPinned(path);
}

function walk(cx: Context, ty: Ty, target: boolean): Place | null {
  const { choices, universe } = cx;
  let at = start(cx, ty);
  // The result of a call and `x!` are no targets; a part of them is one.
  let isTarget = at?.variable != null;
  for (let steps = 0; at !== null; ) {
    const next = universe.steps(at.ty).flatMap((step) => {
      const distance = universe.distance(step.ty, ty);
      return steps + costOf(step) + distance > MOST_STEPS ? [] : ([[step, (step.kind === "some" ? 1 : 6) * (distance === 0 ? 6 : distance === 1 ? 3 : 1)]] as const);
    });
    const isEnd = isSame(at.ty, ty) && (isTarget || !target);
    if (isEnd && (next.length === 0 || !choices.chance(20))) return at;
    if (next.length === 0) return null;
    const step = choices.weighted(next);
    at = project(cx, at, step, target);
    isTarget = step.kind !== "some";
    steps += costOf(step);
  }
  return null;
}

function start(cx: Context, ty: Ty): Place | null {
  const { choices, universe, profile } = cx;
  const isNear = (from: Ty): boolean => universe.distance(from, ty) <= MOST_STEPS - 1;
  if (isAggregateSource(ty) && choices.chance(profile.callRootPercent)) {
    const calls = callsYielding(cx, (ret) => isAggregate(ret) && isNear(ret));
    if (calls.length > 0) {
      const callable = choices.pick(calls);
      return { expr: cx.within(0, (depth) => callOf(cx, callable, depth)), ty: callable.ret, path: null, variable: null, element: null };
    }
  }
  const variables = cx.visible().filter((variable) => isNear(variable.ty));
  if (variables.length === 0) return null;
  const variable = choices.weighted(variables.map((item, i) => [item, weightOf(cx, item, variables.length - i, universe.distance(item.ty, ty))] as const));
  return { expr: variable.expr, ty: variable.ty, path: variable.path, variable, element: null };
}

/** Everything that is worth to be reached through a call: a part of a fresh scalar is not. */
const isAggregateSource = (ty: Ty): boolean => ty.kind !== "fn";

/** Near names and narrowed places are used more often, as in written programs. */
function weightOf(cx: Context, { level, narrowed }: Variable, age: number, distance: number): number {
  const base = narrowed ? 16 : level === cx.fn.level ? 10 : level === 0 ? 4 : 6;
  return Math.max(1, Math.round((base + (age <= 2 ? 6 : 0)) / (1 + distance)));
}

function project(cx: Context, { expr: base, path }: Place, step: Step, target: boolean): Place {
  const ty = text(step.ty);
  const below = (suffix: string): string | null => (path === null ? null : `${path}${suffix}`);
  switch (step.kind) {
    case "field":
      return { expr: expr(ty, base, `.${step.name}`), ty: step.ty, path: below(`.${step.name}`), variable: null, element: null };
    case "item":
      return { expr: expr(ty, base, `[${step.index}]`), ty: step.ty, path: below(`[${step.index}]`), variable: null, element: null };
    case "some":
      return { expr: present(step.ty, base), ty: step.ty, path, variable: null, element: null };
    case "elem":
      return element(cx, base, step.ty, path, target);
    default:
      return unreachable(step, "step");
  }
}

function element(cx: Context, array: Expr, elem: Ty, path: string | null, target: boolean): Place {
  const { choices } = cx;
  const ty = text(elem);
  const form = target || cx.isDeep ? 0 : choices.below(20);
  if (form === 19) return { expr: present(elem, expr(`${ty} | undefined`, array, ".at(", signedIndex(cx, array), ")")), ty: elem, path: null, variable: null, element: null };
  if (form === 18 && choices.chance(40)) return { expr: present(elem, expr(`${ty} | undefined`, array, ".find(", predicate(cx, elem), ")")), ty: elem, path: null, variable: null, element: null };
  const at = index(cx, array);
  return elementAt(array, path, elem, at);
}

/** `array[at]!`. TypeScript compares an element by its index only when that is a literal. */
export function elementAt(array: Expr, path: string | null, elem: Ty, at: Expr): Place {
  const [literal, ...rest] = at.parts;
  const isLiteral = rest.length === 0 && typeof literal === "string" && isNumeral(literal);
  return {
    expr: present(elem, expr(`${text(elem)} | undefined`, array, "[", at, "]")),
    ty: elem,
    path: path === null || !isLiteral ? null : `${path}[${literal}]`,
    variable: null,
    element: { array, index: at },
  };
}

const isNumeral = (source: string): boolean => Number.isInteger(Number(source));

/** An index that is likely inside the array. */
export function index(cx: Context, array: Expr): Expr {
  const { choices, profile } = cx;
  const literal = (): Expr => expr("i32", choices.weighted([["0", 20], ["1", profile.isSmall ? 12 : 3], ["2", profile.isSmall ? 5 : 0]]));
  if (!choices.chance(profile.positionPercent)) return literal();
  const counters = cx.visible().filter(({ isIndex }) => isIndex);
  if (counters.length > 0 && choices.chance(70)) {
    const { expr: counter } = choices.pick(counters);
    return choices.chance(75) ? counter : expr("i32", counter, choices.pick([" + 1", " - 1"]));
  }
  if (choices.chance(50)) return expr("i32", array, `.length - ${choices.weighted([[1, 5], [2, profile.isSmall ? 3 : 1]])}`);
  const scalar = choices.chance(20) ? place(cx, I32) : null;
  return scalar === null ? literal() : expr("i32", "(", scalar.expr, " % 2)");
}

/** A position for `at` and `splice`, which count from the end when it is negative. */
export function signedIndex(cx: Context, array: Expr): Expr {
  const { choices, profile } = cx;
  return choices.chance(profile.positionPercent) ? expr("i32", choices.pick(["-1", "-2", "-1"])) : index(cx, array);
}

/** `(e) => condition`, without an effect of its own. */
export function predicate(cx: Context, elem: Ty): Expr {
  return cx.within(1, () =>
    cx.inFunction(null, () => {
      const name = cx.name("e");
      cx.declare(name, elem);
      return expr("predicate", `(${name}) => `, bool(cx, 0));
    }),
  );
}

/** The assignment of a place. On the guest a write beyond the length stops, as native code does. */
export function assign({ expr: target, element: at }: Place, value: Expr): Stmt {
  if (at === null) return stmt(target, " = ", value, ";");
  return stmt(variant("", "$set("), at.array, variant("[", ", "), at.index, variant("] = ", ", "), value, variant(";", ");"));
}
