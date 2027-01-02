// Expressions for the parts of a value that hold places: the walk down a place tree.

import { unreachable } from "../../support/assert.ts";
import type { Expr, MatchArm } from "./ast.ts";
import { arm, call, closure, deref, field, fieldPat, match, method, pat, path, ref, refMut } from "./build.ts";
import type { EmitContext } from "./emit-context.ts";
import { sumField, variantPath } from "./emit-types.ts";
import { type FieldStorage, isCertain, type NamedPart, placesIn, type PlaceTree, type PlaceType } from "./link-groups.ts";

/** An expression for a part of a value. */
export interface Part {
  /** What `.`, a method and an index follow. */
  readonly base: Expr;
  /** The part itself. */
  readonly place: Expr;
  /** `base` is a variable that holds a reference to the part. */
  readonly isRef: boolean;
}

/** `ref` or `refMut`. */
export type Lend = typeof ref;

/** The value a parameter or the variable of a pattern refers to. */
export const lentPart = (name: string): Part => ({ base: path(name), place: deref(path(name)), isRef: true });
export const lend = (part: Part, by: Lend): Expr => (part.isRef ? part.base : by(part.place));

/** What is in a field: the content of its link or its nest. `own` names the field. */
export function stored(own: Part, kind: FieldStorage["kind"]): Part {
  if (kind === "plain") return own;
  const content = field(own.base, 0);
  return { base: content, place: kind === "link" ? deref(content) : content, isRef: false };
}

/** The field of a struct or a tuple as it is stored. */
export function ownField(of: Part, name: string | number): Part {
  const own = field(of.base, name);
  return { base: own, place: own, isRef: false };
}

export function structPart(cx: EmitContext, tree: Extract<PlaceTree, { readonly kind: "struct" }>, part: NamedPart, at: Part): Part {
  return stored(ownField(at, cx.names.field(tree.shape, part.name)), part.storage.kind);
}

/** What the variable of a `Some` refers to. */
export function somePart(tree: Extract<PlaceTree, { readonly kind: "option" }>, variable: string): Part {
  return stored(lentPart(variable), tree.isLinked ? "link" : "plain");
}

/** Names for the variables of nested patterns. */
export class Variables {
  private count = 0;
  next(): string {
    this.count += 1;
    return this.count === 1 ? "inner" : `inner_${this.count}`;
  }
}

/**
 * A match over the variants of a union or a sum. `body` gets the trees of a variant with the
 * parts they belong to; a variant without places gives `otherwise`.
 */
export function byVariant(
  cx: EmitContext,
  tree: Extract<PlaceTree, { readonly kind: "union" | "sum" }>,
  at: Part,
  { by, names, otherwise }: { readonly by: Lend; readonly names: Variables; readonly otherwise: Expr },
  body: (parts: readonly LocatedTree[]) => Expr,
): Expr {
  const arms: MatchArm[] = [];
  if (tree.kind === "union") {
    for (const variant of tree.variants) {
      const variable = names.next();
      arms.push(arm(pat.tupleStruct(variantPath(cx, tree.id, variant.name), pat.bind(variable)), body([{ tree: variant.tree, at: lentPart(variable) }])));
    }
  } else {
    for (const { name, parts } of tree.variants) {
      if (parts.length === 0) continue;
      const bound = parts.map((part) => ({ part, variable: names.next() }));
      const fields = bound.map(({ part, variable }) => fieldPat(sumField(cx, tree.id, name, part.name), pat.bind(variable)));
      arms.push(arm(pat.struct(variantPath(cx, tree.id, name), fields, true), body(bound.map(({ part, variable }) => ({ tree: part.tree, at: stored(lentPart(variable), part.storage.kind) })))));
    }
  }
  const isAll = tree.kind === "union" ? tree.isAll : tree.variants.every(({ parts }) => parts.length > 0);
  return match(lend(at, by), isAll ? arms : [...arms, arm(pat.wildcard, otherwise)]);
}

export interface LocatedTree {
  readonly tree: PlaceTree;
  readonly at: Part;
}

/** The parts of a struct or a tuple with a tree. */
export function partsOf(cx: EmitContext, tree: Extract<PlaceTree, { readonly kind: "struct" | "tuple" }>, at: Part): readonly LocatedTree[] {
  if (tree.kind === "struct") return tree.parts.map((part) => ({ tree: part.tree, at: structPart(cx, tree, part, at) }));
  return tree.parts.map((part) => ({ tree: part.tree, at: ownField(at, part.index) }));
}

/** A reference to the first place of the type `place`, as an option. */
export function nextPlace(cx: EmitContext, tree: PlaceTree | null, place: PlaceType, at: Part, by: Lend, names = new Variables()): Expr {
  return searched(cx, tree, { places: new Set([place]), found: (_, lent) => call("Some", lent), isCertain: (part) => isCertain(part, place) }, at, by, names);
}

/** What a search through the places of a value looks for. */
export interface Search {
  /** The types of place it stops at. */
  readonly places: ReadonlySet<PlaceType>;
  /** The result at a place that `lent` refers to: an option. */
  readonly found: (place: PlaceType, lent: Expr) => Expr;
  /** The search finds something in every value of the part. */
  readonly isCertain: (part: PlaceTree) => boolean;
}

/** The first result of a search, or None. */
export function searched(cx: EmitContext, tree: PlaceTree | null, search: Search, at: Part, by: Lend, names = new Variables()): Expr {
  const isAbout = (part: PlaceTree): boolean => [...placesIn(part)].some((place) => search.places.has(place));
  if (tree === null || !isAbout(tree)) return path("None");
  const inner = (sub: PlaceTree, part: Part): Expr => searched(cx, sub, search, part, by, names);
  /** A part that always has one, or whichever of them has one. */
  const first = (parts: readonly LocatedTree[]): Expr => {
    const certain = parts.find((part) => search.isCertain(part.tree));
    if (certain !== undefined) return inner(certain.tree, certain.at);
    const [head = path("None"), ...rest] = parts.filter((part) => isAbout(part.tree)).map((part) => inner(part.tree, part.at));
    return rest.reduce<Expr>((sum, each) => method(sum, "or", each), head);
  };
  switch (tree.kind) {
    case "place":
      return search.found(tree.place, lend(at, by));
    case "struct":
    case "tuple":
      return first(partsOf(cx, tree, at));
    case "newtype":
      return inner(tree.tree, ownField(at, 0));
    case "option": {
      const variable = names.next();
      return match(lend(at, by), [
        arm(pat.tupleStruct("Some", pat.bind(variable)), inner(tree.tree, somePart(tree, variable))),
        arm(pat.path("None"), path("None")),
      ]);
    }
    case "union":
    case "sum":
      return byVariant(cx, tree, at, { by, names, otherwise: path("None") }, first);
    case "each": {
      const variable = names.next();
      const elements = method(at.base, by === refMut ? "iter_mut" : "iter");
      return method(method(elements, "rev"), "find_map", closure([pat.bind(variable)], inner(tree.tree, lentPart(variable))));
    }
    default:
      return unreachable(tree, "place tree");
  }
}
