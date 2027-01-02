// The types that hold themselves, and where a value holds values of them.
//
// A *place* is a part of a value behind an allocation: an option of a boxed field, the
// content of a required boxed field, an array. Places whose types reach each other form a
// group. What a place stores in line, down to the next places, is a tree of finite size,
// because a field on every cycle without an array is boxed.
//
// The release, the copy and the comparison of such values are loops over the places
// (`link.rs` of the runtime crate); emit-links.ts writes the parts that depend on the type.

import { bug, unreachable } from "../../support/assert.ts";
import { type Graph, stronglyConnectedComponents } from "../../support/graph.ts";
import type { ShapeId, TyId } from "../../support/ids.ts";
import type { MirProgram } from "../../mir/nodes.ts";
import type { TypeInterner } from "../../types/interner.ts";
import { isWideTuple } from "./emit-types.ts";

export interface PlaceType {
  /**
   * - "option": `Option<Link<T, L>>`, the option type of a boxed field.
   * - "box": the content of a `Link<T, L>` that is always there, the type of a boxed field.
   * - "array": an array whose elements reach it again.
   */
  readonly kind: "option" | "box" | "array";
  /** The option type, the type of the field, the array type. */
  readonly ty: TyId;
  /** What one value at the place is: what is in the box, or an element. */
  readonly content: TyId;
}

export interface LinkGroup {
  readonly places: readonly PlaceType[];
  /** The structs and sums with such places in their own storage: their fields are on a cycle. */
  readonly owners: ReadonlySet<TyId>;
}

/** How a field stores its value: as it is, in a `Link`, or in a `Nest`. */
export type FieldStorage =
  | { readonly kind: "plain" }
  | { readonly kind: "link" | "nest"; readonly group: LinkGroup };

/** The places of one group in the storage of a type. */
export type PlaceTree =
  | { readonly kind: "place"; readonly place: PlaceType }
  | { readonly kind: "struct"; readonly shape: ShapeId; readonly parts: readonly NamedPart[] }
  | { readonly kind: "sum"; readonly id: TyId; readonly variants: readonly { readonly name: string; readonly parts: readonly NamedPart[] }[] }
  | { readonly kind: "tuple"; readonly parts: readonly { readonly index: number; readonly tree: PlaceTree }[] }
  /** `variants` are those with a place; `isAll` when no other exists. */
  | { readonly kind: "union"; readonly id: TyId; readonly variants: readonly { readonly name: string; readonly tree: PlaceTree }[]; readonly isAll: boolean }
  | { readonly kind: "newtype"; readonly tree: PlaceTree }
  /** `isLinked`: the option of a place, whose value is in a `Link`. */
  | { readonly kind: "option"; readonly isLinked: boolean; readonly tree: PlaceTree }
  /** The elements of an array that is stored in line, or of the array of a place. */
  | { readonly kind: "each"; readonly tree: PlaceTree };

export interface NamedPart {
  readonly name: string;
  readonly storage: FieldStorage;
  readonly tree: PlaceTree;
}

interface Field {
  readonly name: string;
  readonly ty: TyId;
  readonly boxed: boolean;
}

/** What the analysis asks of the emitter's tables. */
export interface LinkQuery {
  readonly program: MirProgram;
  readonly types: TypeInterner;
  boxedOption(ty: TyId): boolean;
}

const PLAIN: FieldStorage = { kind: "plain" };

export class LinkGroups {
  readonly groups: readonly LinkGroup[];
  /** By the type of the place. No type is a place of two kinds: a boxed field of an option type is an "option". */
  private readonly groupOf = new Map<PlaceType, LinkGroup>();
  /** `T | null` and `T | undefined` are one Rust type, and so one type of place. */
  private readonly placeOf = new Map<TyId, PlaceType>();

  constructor(private readonly cx: LinkQuery) {
    const places = this.discover();
    const index = new Map(places.map((place, i) => [place, i]));
    const inner = places.map((place) => this.inLine(place.content));
    const graph: Graph<number> = {
      size: places.length,
      successors: (i) => [...(inner[i]?.places.keys() ?? [])].map((ty) => index.get(this.place(ty)) ?? bug("a place that was not found")),
    };
    const groups: LinkGroup[] = [];
    for (const { nodes, cyclic } of stronglyConnectedComponents(graph)) {
      if (!cyclic) continue;
      const members = nodes.flatMap((i) => places[i] ?? []);
      const group: LinkGroup = { places: members, owners: new Set(nodes.flatMap((i) => [...(inner[i]?.owners ?? [])])) };
      groups.push(group);
      for (const place of members) this.groupOf.set(place, group);
    }
    this.groups = groups;
  }

  /** The group of an option type whose values are behind a `Link`. */
  ofOption(ty: TyId): LinkGroup {
    return this.group(ty) ?? bug("the option of a boxed field is on no cycle", { pass: "emit-rust" });
  }

  /** `owner` is the struct or the sum with the field. */
  storage(owner: TyId, { ty, boxed }: Pick<Field, "ty" | "boxed">): FieldStorage {
    if (boxed && !this.cx.boxedOption(ty)) return { kind: "link", group: this.group(ty) ?? bug("a boxed field is on no cycle", { pass: "emit-rust" }) };
    for (const array of this.arraysAt(ty)) {
      const group = this.group(array);
      if (group?.owners.has(owner)) return { kind: "nest", group };
    }
    return PLAIN;
  }

  /** The places of the group in the storage of a value. Null when it has none. */
  tree(group: LinkGroup, id: TyId): PlaceTree | null {
    const place = this.placeOf.get(id);
    // A place of another group, or of none, does not lead back to this group.
    if (place !== undefined && place.kind !== "box") return this.groupOf.get(place) === group ? { kind: "place", place } : null;
    const { types, program } = this.cx;
    const ty = types.get(id);
    const inner = (part: TyId, around: (tree: PlaceTree) => PlaceTree): PlaceTree | null => {
      const tree = this.tree(group, part);
      return tree && around(tree);
    };
    const each = (tree: PlaceTree): PlaceTree => ({ kind: "each", tree });
    const named = (owner: TyId, fields: readonly Field[]) => fields.flatMap((field) => this.part(group, owner, field));
    switch (ty.kind) {
      case "object": {
        const parts = named(id, program.types.structs.get(ty.shape).fields);
        return parts.length === 0 ? null : { kind: "struct", shape: ty.shape, parts };
      }
      case "sum": {
        const variants = program.types.sums.get(ty.def).variants.map(({ name, fields }) => ({ name, parts: named(id, fields) }));
        return variants.some(({ parts }) => parts.length > 0) ? { kind: "sum", id, variants } : null;
      }
      case "union": {
        const members = types.unionDef(ty.def).variants;
        const variants = program.types.unions.get(ty.def).variantNames.flatMap((name, i) => {
          const shape = members[i]?.shape ?? bug("a union has more variant names than members");
          const tree = this.tree(group, types.object(shape));
          return tree === null ? [] : [{ name, tree }];
        });
        return variants.length === 0 ? null : { kind: "union", id, variants, isAll: variants.length === members.length };
      }
      case "tuple": {
        const parts = ty.elems.flatMap((elem, index) => {
          const tree = this.tree(group, elem);
          return tree === null ? [] : [{ index, tree }];
        });
        return parts.length === 0 ? null : { kind: "tuple", parts };
      }
      case "newtype":
        return inner(types.newtype(ty.def).base, (tree) => ({ kind: "newtype", tree }));
      case "option":
        return inner(ty.inner, (tree) => ({ kind: "option", isLinked: false, tree }));
      case "fixed":
        return inner(ty.elem, each);
      case "cap": {
        const elem = types.elementType(ty.inner);
        return elem === undefined ? null : inner(elem, each);
      }
      case "error":
      case "never":
      case "unit":
      case "null":
      case "bool":
      case "int":
      case "usize":
      case "float":
      case "str":
      case "enum":
      case "array":
      case "fn":
      case "cell":
      case "view":
      case "noderef":
      case "task":
      case "param":
      case "unitref":
      case "instance":
      case "unitdata":
        return null;
      default:
        return unreachable(ty, "type");
    }
  }

  private part(group: LinkGroup, owner: TyId, field: Field): readonly NamedPart[] {
    const storage = this.storage(owner, field);
    // What another group stores in a box of its own is released there.
    if (storage.kind === "link") return storage.group === group ? [{ name: field.name, storage, tree: { kind: "place", place: this.place(field.ty) } }] : [];
    const tree = this.tree(group, field.ty);
    return tree === null ? [] : [{ name: field.name, storage, tree }];
  }

  /** What a value at the place has inside: the tree of the option, of the content of the box, or of the elements. */
  inside(group: LinkGroup, { kind, content }: PlaceType): PlaceTree | null {
    const tree = this.tree(group, content);
    if (tree === null || kind === "box") return tree;
    return kind === "option" ? { kind: "option", isLinked: true, tree } : { kind: "each", tree };
  }

  /** The types of the values in the links of the group and in its nests, one for each Rust type. */
  contents(group: LinkGroup): { readonly links: readonly TyId[]; readonly nests: readonly TyId[] } {
    const { program, types } = this.cx;
    const links: TyId[] = [];
    const nests: TyId[] = [];
    const isNew = (ty: TyId) => ![...links, ...nests].some((other) => this.isSameRust(ty, other));
    for (const { kind, content } of group.places) if (kind !== "array" && isNew(content)) links.push(content);
    const fields = (owner: TyId, all: readonly Field[]) => {
      for (const field of all) {
        const storage = this.storage(owner, field);
        if (storage.kind === "nest" && storage.group === group && isNew(field.ty)) nests.push(field.ty);
      }
    };
    for (const { shape, fields: all } of program.types.structs.values()) fields(types.object(shape), all);
    for (const { id, variants } of program.types.sums) for (const variant of variants) fields(types.sum(id), variant.fields);
    return { links, nests };
  }

  /** The type of place that a copy or a comparison of the content of a link follows: one that holds such contents. */
  placeWith(group: LinkGroup, content: TyId): PlaceType | null {
    const same = group.places.filter((place) => place.kind !== "array" && this.isSameRust(place.content, content));
    return same.find(({ kind }) => kind === "option") ?? same[0] ?? null;
  }

  private group(ty: TyId): LinkGroup | undefined {
    const place = this.placeOf.get(ty);
    return place && this.groupOf.get(place);
  }

  private place(ty: TyId): PlaceType {
    return this.placeOf.get(ty) ?? bug("a type that is no place", { pass: "emit-rust" });
  }

  // ---------------------------------------------------------------- discovery

  /** Every place the structs and sums lead to, in the order of the tables. */
  private discover(): readonly PlaceType[] {
    const { program, types } = this.cx;
    const found = new Set<PlaceType>();
    const add = (root: TyId) => {
      for (const [ty, place] of this.inLine(root).places) {
        if (this.placeOf.has(ty)) continue;
        const known = [...found].find((other) => other.kind === place.kind && this.isSameRust(other.ty, ty));
        this.placeOf.set(ty, known ?? place);
        if (known === undefined) found.add(place);
      }
    };
    for (const shape of program.types.structs.keys()) add(types.object(shape));
    for (const { id } of program.types.sums) add(types.sum(id));
    // The iteration visits the places that are added while it runs.
    for (const place of found) add(place.content);
    return [...found];
  }

  /** The two types have one representation. */
  private isSameRust(a: TyId, b: TyId): boolean {
    if (a === b) return true;
    const { types } = this.cx;
    const [left, right] = [types.get(a), types.get(b)];
    switch (left.kind) {
      case "unit":
      case "null":
        return right.kind === "unit" || right.kind === "null";
      case "option":
        return right.kind === "option" && this.cx.boxedOption(a) === this.cx.boxedOption(b) && this.isSameRust(left.inner, right.inner);
      case "array":
        return right.kind === "array" && this.isSameRust(left.elem, right.elem);
      case "fixed":
        return right.kind === "fixed" && left.len === right.len && this.isSameRust(left.elem, right.elem);
      case "cap":
        return right.kind === "cap" && left.capacity === right.capacity && this.isSameRust(left.inner, right.inner);
      case "tuple":
        // A wide tuple is a struct of its own.
        if (right.kind !== "tuple" || left.elems.length !== right.elems.length || isWideTuple(left)) return false;
        return left.elems.every((elem, i) => this.isSameRust(elem, right.elems[i] ?? types.error));
      case "error":
      case "never":
      case "bool":
      case "int":
      case "usize":
      case "float":
      case "str":
      case "enum":
      case "newtype":
      case "object":
      case "union":
      case "fn":
      case "cell":
      case "view":
      case "noderef":
      case "task":
      case "param":
      case "sum":
      case "unitref":
      case "instance":
      case "unitdata":
        return false;
      default:
        return unreachable(left, "type");
    }
  }

  /** What the storage of a value has in line: the places, which are not entered, and the structs and sums. */
  private inLine(root: TyId): { readonly places: ReadonlyMap<TyId, PlaceType>; readonly owners: ReadonlySet<TyId> } {
    const { types, program } = this.cx;
    const places = new Map<TyId, PlaceType>();
    const owners = new Set<TyId>();
    const seen = new Set([root]);
    const fields = (owner: TyId, all: readonly Field[]) => {
      owners.add(owner);
      for (const { ty, boxed } of all) {
        if (boxed && !this.cx.boxedOption(ty)) places.set(ty, { kind: "box", ty, content: ty });
        else seen.add(ty);
      }
    };
    // The iteration visits the types that are added while it runs.
    for (const id of seen) {
      const ty = types.get(id);
      if (ty.kind === "option" && this.cx.boxedOption(id)) places.set(id, { kind: "option", ty: id, content: ty.inner });
      else if (ty.kind === "array") places.set(id, { kind: "array", ty: id, content: ty.elem });
      else if (ty.kind === "object") fields(id, program.types.structs.get(ty.shape).fields);
      else if (ty.kind === "sum") for (const { fields: own } of program.types.sums.get(ty.def).variants) fields(id, own);
      else if (ty.kind === "cap") seen.add(types.elementType(ty.inner) ?? types.str);
      else for (const part of types.children(id)) seen.add(part);
    }
    return { places, owners };
  }

  /** The array types a field stores in line without a struct, a union or a sum around them. */
  private arraysAt(root: TyId): readonly TyId[] {
    const { types } = this.cx;
    const seen = new Set([root]);
    const arrays: TyId[] = [];
    for (const id of seen) {
      const ty = types.get(id);
      switch (ty.kind) {
        case "array":
          arrays.push(id);
          break;
        case "option":
          // What is behind a box is released with the box.
          if (!this.cx.boxedOption(id)) seen.add(ty.inner);
          break;
        case "cap":
          seen.add(types.elementType(ty.inner) ?? types.str);
          break;
        case "newtype":
        case "fixed":
        case "tuple":
          for (const part of types.children(id)) seen.add(part);
          break;
        case "error":
        case "never":
        case "unit":
        case "null":
        case "bool":
        case "int":
        case "usize":
        case "float":
        case "str":
        case "enum":
        case "object":
        case "union":
        case "fn":
        case "cell":
        case "view":
        case "noderef":
        case "task":
        case "param":
        case "sum":
        case "unitref":
        case "instance":
        case "unitdata":
          break;
        default:
          unreachable(ty, "type");
      }
    }
    return arrays;
  }
}

// ---------------------------------------------------------------- questions about a tree

/** Every type of place in the tree. */
export function placesIn(tree: PlaceTree): ReadonlySet<PlaceType> {
  const found = new Set<PlaceType>();
  const visit = (at: PlaceTree): void => {
    switch (at.kind) {
      case "place":
        found.add(at.place);
        return;
      case "struct":
      case "tuple":
        for (const part of at.parts) visit(part.tree);
        return;
      case "sum":
        for (const { parts } of at.variants) for (const part of parts) visit(part.tree);
        return;
      case "union":
        for (const variant of at.variants) visit(variant.tree);
        return;
      case "option":
      case "newtype":
      case "each":
        return visit(at.tree);
      default:
        return unreachable(at, "place tree");
    }
  };
  visit(tree);
  return found;
}

/** Every value of the type has a place of the type `place`. */
export function isCertain(tree: PlaceTree, place: PlaceType): boolean {
  switch (tree.kind) {
    case "place":
      return tree.place === place;
    case "struct":
    case "tuple":
      return tree.parts.some((part) => isCertain(part.tree, place));
    case "sum":
      return tree.variants.every(({ parts }) => parts.some((part) => isCertain(part.tree, place)));
    case "union":
      return tree.isAll && tree.variants.every((variant) => isCertain(variant.tree, place));
    case "newtype":
      return isCertain(tree.tree, place);
    case "option":
    case "each":
      return false;
    default:
      return unreachable(tree, "place tree");
  }
}

/** What one value can have: a bit per combination of "a place of the type" (1) and "a place of another type" (2). */
type Combinations = number;
const NEITHER: Combinations = 1 << 0;
const OWN: Combinations = 1 << 1;
const OTHER: Combinations = 1 << 2;

function together(a: Combinations, b: Combinations): Combinations {
  let all = 0;
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) if ((a & (1 << i)) !== 0 && (b & (1 << j)) !== 0) all |= 1 << (i | j);
  return all;
}

/** Whether a value can have places of the group and none of the type `place`: no list of `place` can go through it. */
export function canLack(tree: PlaceTree, place: PlaceType): boolean {
  const of = (at: PlaceTree): Combinations => {
    const all = (parts: readonly { readonly tree: PlaceTree }[]) => parts.reduce((sum, part) => together(sum, of(part.tree)), NEITHER);
    switch (at.kind) {
      case "place":
        return at.place === place ? OWN : OTHER;
      case "struct":
      case "tuple":
        return all(at.parts);
      case "sum":
        return at.variants.reduce((any, { parts }) => any | all(parts), 0);
      case "union":
        return at.variants.reduce((any, variant) => any | of(variant.tree), at.isAll ? 0 : NEITHER);
      case "newtype":
        return of(at.tree);
      case "option":
        return NEITHER | of(at.tree);
      case "each": {
        const elem = NEITHER | of(at.tree);
        // Two elements can have what one has not, and a third adds nothing.
        return together(elem, elem);
      }
      default:
        return unreachable(at, "place tree");
    }
  };
  return (of(tree) & OTHER) !== 0;
}

/**
 * The part with the place that `next` gives, where it is the same for every value: the first
 * one that always has such a place, or the only one that can have one.
 */
export function partWithNext<P extends { readonly tree: PlaceTree }>(parts: readonly P[], place: PlaceType): P | null {
  const certain = parts.find((part) => isCertain(part.tree, place));
  const able = parts.filter((part) => placesIn(part.tree).has(place));
  return certain ?? (able.length === 1 ? (able[0] ?? null) : null);
}

/** `next` names the same place in two values of one form, so a loop over it can copy and compare. */
export function isChain(tree: PlaceTree, place: PlaceType): boolean {
  switch (tree.kind) {
    case "place":
      return tree.place === place;
    case "struct":
    case "tuple": {
      const part = partWithNext<{ readonly tree: PlaceTree }>(tree.parts, place);
      return part !== null && isChain(part.tree, place);
    }
    case "union": {
      const able = tree.variants.filter((variant) => placesIn(variant.tree).has(place));
      return able.length > 0 && able.every((variant) => isChain(variant.tree, place));
    }
    case "option":
    case "newtype":
      return isChain(tree.tree, place);
    case "sum":
    case "each":
      return false;
    default:
      return unreachable(tree, "place tree");
  }
}
