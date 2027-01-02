// Arrays and optional values made from other arrays. Most of these share the elements.

import type { Context } from "./context.ts";
import { named, value } from "./exprs.ts";
import { arrayFromLibrary } from "./library.ts";
import { index, place, predicate, signedIndex } from "./places.ts";
import { functionBody } from "./stmts.ts";
import { type Expr, expr } from "./tree.ts";
import { arrayOf, isAggregate, type Ty, text } from "./types.ts";

type ArrayTy = Extract<Ty, { readonly kind: "array" }>;

export function deriveArray(cx: Context, ty: ArrayTy, nesting: number): Expr | null {
  const { choices } = cx;
  const { elem } = ty;
  if (!isAggregate(elem) && choices.chance(cx.profile.libraryPercent)) {
    const made = arrayFromLibrary(cx, elem, nesting);
    if (made !== null) return made;
  }
  const kind = choices.weighted([
    ["filter", 4],
    ["slice", 4],
    ["concat", 2],
    ["append", 4],
    ["reversed", 1],
    ["sorted", 3],
    ["with", 2],
    ["splice", 2],
    ["map", 5],
    ["generate", 3],
    ["flat", 1],
  ]);
  if (kind === "generate") {
    const count = choices.between(1, 3);
    return expr(text(ty), `Array.from({ length: ${count} }, `, callback(cx, [], elem, nesting, true), ")");
  }
  if (kind === "map") {
    const sources = cx.pool.flatMap(([type, weight]) => (type.kind === "array" ? [[type, weight] as const] : []));
    if (sources.length === 0) return null;
    const source = choices.weighted(sources);
    const from = place(cx, source);
    return from === null ? null : expr(text(ty), from.expr, ".map(", callback(cx, [source.elem], elem, nesting, true), ")");
  }
  if (kind === "flat") {
    const from = place(cx, arrayOf(ty));
    return from === null ? null : expr(text(ty), from.expr, ".flat()");
  }
  const array = place(cx, ty)?.expr;
  if (array === undefined) return null;
  switch (kind) {
    case "filter":
      return expr(text(ty), array, ".filter(", predicate(cx, elem), ")");
    case "slice":
      return expr(text(ty), array, `.slice(${choices.pick(["", "1", "0, 1", "0, 2", "-1"])})`);
    case "concat":
      return expr(text(ty), array, ".concat(", place(cx, ty)?.expr ?? array, ")");
    case "append": {
      const added = value(cx, elem, nesting + 1);
      return choices.chance(70) ? expr(text(ty), "[...", array, ", ", added, "]") : expr(text(ty), "[", added, ", ...", array, "]");
    }
    case "reversed":
      return expr(text(ty), array, ".toReversed()");
    case "sorted": {
      const order = comparator(cx, elem);
      return order === null ? null : expr(text(ty), array, ".toSorted(", order, ")");
    }
    case "with":
      return expr(text(ty), array, ".with(", index(cx, array), ", ", value(cx, elem, nesting + 1), ")");
    case "splice":
      return expr(text(ty), array, ".splice(", signedIndex(cx, array), `, ${choices.between(1, 2)})`);
    default:
      return null;
  }
}

/** `ty`: the optional type with `undefined`, which is what an array gives for an absent element. */
export function deriveOption(cx: Context, ty: Ty): Expr | null {
  const { choices } = cx;
  if (ty.kind !== "option") return null;
  const elem = ty.inner;
  const array = place(cx, arrayOf(elem))?.expr;
  if (array === undefined) return null;
  const kind = choices.weighted([
    ["index", 6],
    ["at", 2],
    ["find", 5],
    ["findLast", 1],
    ["pop", 3],
    ["shift", 2],
  ]);
  switch (kind) {
    case "index":
      return expr(text(ty), array, "[", index(cx, array), "]");
    case "at":
      return expr(text(ty), array, ".at(", signedIndex(cx, array), ")");
    case "find":
    case "findLast":
      return expr(text(ty), array, `.${kind}(`, predicate(cx, elem), ")");
    default:
      return expr(text(ty), array, `.${kind}()`);
  }
}

/** A callback without annotations on its parameters. `withIndex`: it also takes the position. */
export function callback(cx: Context, params: readonly Ty[], ret: Ty, nesting: number, withIndex: boolean): Expr {
  const { choices } = cx;
  return cx.inFunction(ret, () => {
    const names = params.map((ty) => {
      const name = cx.name("e");
      cx.declare(name, ty);
      return name;
    });
    if (withIndex && (params.length === 0 || choices.chance(25))) {
      if (params.length === 0) names.push("_");
      const position = cx.name("i");
      cx.declare(position, { kind: "i32" }, { isIndex: true });
      names.push(position);
    }
    const head = `(${names.join(", ")})${ret.kind === "unit" ? "" : `: ${text(ret)}`} => `;
    if (ret.kind === "unit" || choices.chance(35)) return expr("callback", head, functionBody(cx, ret, choices.between(1, 2)));
    // The element itself is the common result for a type both have.
    const [only] = params;
    const same = only !== undefined && text(only) === text(ret) && isAggregate(ret) && choices.chance(30) ? named(cx, ret) : null;
    return expr("callback", head, "(", same ?? value(cx, ret, nesting + 1), ")");
  });
}

/** An order of the elements by one integer of each. Null: an element has none. */
export function comparator(cx: Context, elem: Ty): Expr | null {
  const [a, b] = ["a", "b"];
  // By a part of the value: elements that are equal to the order then differ, and keep their places.
  const isPart = cx.choices.chance(65);
  if (isPart && elem.kind === "i32") return expr("comparator", `(${a}, ${b}) => (${a} % 3) - (${b} % 3)`);
  if (isPart && elem.kind === "str") return expr("comparator", `(${a}, ${b}) => ${a}.length - ${b}.length`);
  if (elem.kind === "i32" || elem.kind === "f64") return expr("comparator", `(${a}, ${b}) => ${a} - ${b}`);
  if (elem.kind === "str") return expr("comparator", `(${a}, ${b}) => (${a} < ${b} ? -1 : ${a} > ${b} ? 1 : 0)`);
  const field = cx.universe.fields(elem).find(({ ty }) => ty.kind === "i32");
  if (field === undefined) return null;
  const [first, second] = cx.choices.chance(50) ? [a, b] : [b, a];
  const part = isPart ? " % 2" : "";
  return expr("comparator", `(${a}, ${b}) => ${first}.${field.name}${part} - ${second}.${field.name}${part}`);
}
