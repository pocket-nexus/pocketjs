// Expressions of a wanted type.

import { bug, unreachable } from "../../support/assert.ts";
import { callOf, callsYielding, callValue } from "./calls.ts";
import { type Context, MOST_NESTING } from "./context.ts";
import { deriveArray, deriveOption } from "./derive.ts";
import { place } from "./places.ts";
import type { ValueKind } from "./profiles.ts";
import { functionBody } from "./stmts.ts";
import { type Expr, expr, exprs, item, list } from "./tree.ts";
import { BOOL, type Field, I32, isAggregate, isSame, optionOf, STR, text, type Ty } from "./types.ts";

/** An expression of the type. `nesting`: the number of expressions around it. */
export function value(cx: Context, ty: Ty, nesting: number): Expr {
  return cx.within(nesting, (depth) => valueAt(cx, ty, depth));
}

function valueAt(cx: Context, ty: Ty, nesting: number): Expr {
  switch (ty.kind) {
    case "i32":
      return int(cx, nesting);
    case "bool":
      return bool(cx, nesting);
    case "str":
      return str(cx, nesting);
    default:
      return aggregate(cx, ty, nesting);
  }
}

function aggregate(cx: Context, ty: Ty, nesting: number): Expr {
  if (nesting >= MOST_NESTING) return fresh(cx, ty, nesting);
  const { choices, profile } = cx;
  const kind = choices.weighted<ValueKind>([
    ["fresh", profile.values.fresh],
    ["place", profile.values.place],
    ["call", profile.values.call],
    ["choose", profile.values.choose],
    ["derive", profile.values.derive],
  ]);
  return aggregateFrom(cx, ty, nesting, kind) ?? fresh(cx, ty, nesting);
}

function aggregateFrom(cx: Context, ty: Ty, nesting: number, kind: ValueKind): Expr | null {
  const { choices } = cx;
  switch (kind) {
    case "fresh":
      return null;
    case "place":
      return widened(cx, ty) ?? named(cx, ty);
    case "call": {
      const calls = callsYielding(cx, (ret) => isSame(ret, ty));
      if (calls.length === 0 || choices.chance(15)) return callValue(cx, (ret) => isSame(ret, ty), nesting);
      return callOf(cx, choices.pick(calls), nesting);
    }
    case "choose": {
      const first = place(cx, ty)?.expr;
      if (first === undefined) return null;
      if (ty.kind !== "option" && choices.chance(40)) {
        const maybe = place(cx, optionOf(ty));
        // Where the place is known to be present, TypeScript gives it the type `never` on the right.
        if (maybe !== null && (maybe.path === null || !cx.isPinned(maybe.path))) return expr(text(ty), "(", maybe.expr, " ?? ", choices.chance(50) ? first : fresh(cx, ty, nesting + 1), ")");
      }
      const second = choices.chance(70) ? (place(cx, ty)?.expr ?? fresh(cx, ty, nesting + 1)) : fresh(cx, ty, nesting + 1);
      return expr(text(ty), "(", bool(cx, nesting + 1), " ? ", first, " : ", second, ")");
    }
    case "derive":
      if (ty.kind === "array") return deriveArray(cx, ty, nesting);
      if (ty.kind === "option") return deriveOption(cx, ty);
      return ty.kind === "record" ? spread(cx, ty.name, nesting) : null;
    default:
      return unreachable(kind, "source of a value");
  }
}

/** A name of a type with fewer properties for an object, or for an array of objects. */
function widened(cx: Context, ty: Ty): Expr | null {
  const source = cx.universe.widened.get(text(ty));
  if (source === undefined || !cx.choices.chance(60)) return null;
  const found = place(cx, source);
  return found === null ? null : expr(text(ty), found.expr);
}

/** A second name. A whole local is often not used again. */
export function named(cx: Context, ty: Ty): Expr | null {
  const found = place(cx, ty);
  if (found === null) return null;
  const { variable } = found;
  if (variable !== null && variable.level > 0 && !variable.narrowed && isAggregate(ty) && variable.path !== "this" && cx.choices.chance(cx.profile.consumePercent)) cx.consume(variable);
  return found.expr;
}

/** `{ ...place, f: value }` */
function spread(cx: Context, name: string, nesting: number): Expr | null {
  const ty: Ty = { kind: "record", name };
  const source = place(cx, ty);
  if (source === null) return null;
  const changed = cx.universe.fields(ty).filter(({ optional }) => !optional && cx.choices.chance(40));
  return expr(name, "{ ", list([item(null, "...", source.expr), ...changed.map((field) => fieldItem(cx, name, field, nesting))]), " }");
}

export const fieldTag = (owner: string, field: string): string => `field:${owner}.${field}`;

function fieldItem(cx: Context, owner: string, { name, ty }: Field, nesting: number) {
  return item(fieldTag(owner, name), `${name}: `, value(cx, ty, nesting + 1));
}

/** A new object, or a scalar literal. Its parts can be places. */
export function fresh(cx: Context, ty: Ty, nesting: number): Expr {
  const { choices, universe } = cx;
  const ends = nesting >= MOST_NESTING;
  const inner = (type: Ty): Expr => (ends ? fresh(cx, type, nesting + 1) : value(cx, type, nesting + 1));
  switch (ty.kind) {
    case "i32":
      return expr("i32", String(choices.between(1, 9)));
    case "bool":
      return expr("boolean", choices.pick(["true", "false"]));
    case "str":
      return expr("string", choices.pick(['"a"', '"b"', '"c"', '""']));
    case "option":
      return choices.chance(ends ? 50 : 75) ? inner(ty.inner) : cx.none(ty.inner);
    case "array": {
      // An array of a type that contains the array ends the recursion.
      const isRecursive = universe.distance(ty.elem, ty) < Infinity;
      const count = nesting > MOST_NESTING ? (isRecursive ? 0 : choices.between(1, 2)) : choices.weighted([[0, 1], [1, 2], [2, 14], [3, 8]]);
      return expr(text(ty), "[", exprs(Array.from({ length: count }, () => inner(ty.elem))), "]");
    }
    case "tuple":
      return expr(text(ty), "[", list(ty.items.map((type) => item(`item:${text(ty)}`, inner(type)))), "]");
    case "record": {
      const fields = universe.fields(ty).filter(({ optional }) => !optional || (nesting <= MOST_NESTING && choices.chance(60)));
      return expr(ty.name, "{ ", list(fields.map((field) => item(fieldTag(ty.name, field.name), `${field.name}: `, inner(field.ty)))), " }");
    }
    case "class":
      return expr(ty.name, `new ${ty.name}(`, list(constructorParams(cx, ty.name).map(({ name, ty: type }) => item(fieldTag(ty.name, name), inner(type)))), ")");
    case "union": {
      const { tag, fields } = choices.pick(universe.members(ty.name));
      const args = fields.map(({ name, ty: type }) => item(fieldTag(`${ty.name}.${tag}`, name), inner(type)));
      return expr(ty.name, `${factoryName(ty.name, tag)}(`, list(args), ")");
    }
    case "fn":
      if (ends) return expr(text(ty), `(${ty.params.map((param, i) => `_${i}: ${text(param)}`).join(", ")}): ${text(ty.ret)} => `, ...(ty.ret.kind === "unit" ? ["{}"] : ["(", fresh(cx, ty.ret, nesting + 1), ")"]));
      return lambda(cx, ty.params, ty.ret, nesting + 1);
    case "unit":
    case "member":
      return bug(`no value of the type ${text(ty)}`);
    default:
      return unreachable(ty, "type");
  }
}

/** The fields a constructor gets. The others have an initialiser. */
export function constructorParams(cx: Context, name: string): readonly Field[] {
  return cx.universe.fields({ kind: "class", name }).filter(({ ty }) => ty.kind !== "i32" && ty.kind !== "option");
}

/**
 * A function that makes one member of a union. TypeScript narrows a variable to the member a
 * literal has, and a later test of another tag would be an error.
 */
export const factoryName = (union: string, tag: string): string => `make${union}${tag.toUpperCase()}`;

/** An arrow function with annotated parameters. */
export function lambda(cx: Context, params: readonly Ty[], ret: Ty, nesting: number): Expr {
  const ty: Ty = { kind: "fn", params, ret };
  const names = params.map(() => cx.name("a"));
  const head = `(${names.map((name, i) => `${name}: ${text(params[i] ?? bug("a name without a type"))}`).join(", ")}): ${text(ret)} => `;
  return cx.inFunction(ret, () => {
    names.forEach((name, i) => cx.declare(name, params[i] ?? bug("a name without a type")));
    if (ret.kind === "unit" || cx.choices.chance(60)) return expr(text(ty), head, functionBody(cx, ret, cx.choices.between(1, 2)));
    return expr(text(ty), head, "(", value(cx, ret, nesting + 1), ")");
  });
}

const OPERATORS = ["<", ">", "<=", ">="] as const;

/**
 * A condition. Equality of a string or number with a literal narrows the operand to the
 * literal, and a second test would be an error, so equality applies to computed values.
 */
export function bool(cx: Context, nesting: number): Expr {
  return cx.within(nesting, (depth) => boolAt(cx, depth));
}

function boolAt(cx: Context, nesting: number): Expr {
  const { choices, universe } = cx;
  const kind = choices.below(nesting >= MOST_NESTING ? 6 : 14);
  if (kind < 6) return expr("boolean", int(cx, MOST_NESTING), ` ${choices.pick(OPERATORS)} `, String(choices.between(1, 9)));
  if (kind < 8) return expr("boolean", "(", int(cx, nesting + 1), ") % 2 === 0");
  if (kind < 10) {
    const found = place(cx, BOOL);
    if (found !== null) return expr("boolean", choices.chance(30) ? "!" : "", found.expr);
  }
  const arrays = cx.visible().flatMap(({ ty }) => universe.steps(ty).map((step) => step.ty).concat(ty)).filter(({ kind: type }) => type === "array");
  if (kind < 12 && arrays.length > 0) {
    const array = place(cx, choices.pick(arrays));
    if (array !== null) return expr("boolean", array.expr, `.length > ${choices.below(3)}`);
  }
  const maybe = chained(cx);
  if (maybe !== null) return expr("boolean", maybe, ` > ${choices.between(1, 5)}`);
  return expr("boolean", int(cx, MOST_NESTING), ` < ${choices.between(1, 9)}`);
}

/**
 * `(place?.n ?? 0)`. A test against `undefined` would narrow the place in both branches of
 * the statement around it; `if` statements that narrow are productions of their own.
 */
function chained(cx: Context): Expr | null {
  const { choices, universe } = cx;
  const options = cx.pool.flatMap(([ty]) => (ty.kind === "option" ? [ty] : []));
  if (options.length === 0) return null;
  const ty = choices.pick(options);
  const field = universe.fields(ty.inner).find((one) => one.ty.kind === "i32");
  const option = field === undefined ? null : place(cx, ty);
  return field === undefined || option === null ? null : expr("i32", "(", option.expr, `?.${field.name} ?? ${choices.below(9)})`);
}

/** An integer. Sums are taken modulo a small number, so nothing leaves the range of `i32`. */
export function int(cx: Context, nesting: number): Expr {
  return cx.within(nesting, (depth) => intAt(cx, depth));
}

function intAt(cx: Context, nesting: number): Expr {
  const { choices } = cx;
  const kind = choices.below(nesting >= MOST_NESTING ? 10 : 20);
  if (kind < 9) {
    const found = place(cx, I32);
    if (found !== null) return found.expr;
  }
  if (kind < 12) return fresh(cx, I32, nesting);
  if (kind < 15) return expr("i32", "(", int(cx, nesting + 1), choices.pick([" + ", " - "]), int(cx, nesting + 1), ") % 97");
  if (kind < 17) {
    const calls = callsYielding(cx, (ret) => ret.kind === "i32");
    if (calls.length > 0) return callOf(cx, choices.pick(calls), nesting);
    const called = callValue(cx, (ret) => ret.kind === "i32", nesting);
    if (called !== null) return called;
  }
  if (kind < 18) {
    const array = anyArray(cx);
    if (array !== null) return expr("i32", array.expr, ".length");
  }
  if (kind < 19) {
    const maybe = chained(cx);
    if (maybe !== null) return maybe;
  }
  return expr("i32", "(", bool(cx, nesting + 1), " ? ", int(cx, nesting + 1), " : ", int(cx, nesting + 1), ")");
}

/** A place of some array type of the program. */
export function anyArray(cx: Context) {
  const arrays = cx.pool.flatMap(([ty, weight]) => (ty.kind === "array" ? [[ty, weight] as const] : []));
  return arrays.length === 0 ? null : place(cx, cx.choices.weighted(arrays));
}

function str(cx: Context, nesting: number): Expr {
  const { choices } = cx;
  const kind = choices.below(10);
  if (kind < 5) {
    const found = place(cx, STR);
    if (found !== null) return found.expr;
  }
  if (kind < 7 && nesting < MOST_NESTING) return expr("string", "`${", int(cx, nesting + 1), "}`");
  return fresh(cx, STR, nesting);
}
