// The locations of function values and their unification.
//
// A slot stands for the function types inside the type of one location. It has the structure
// of the type down to the function types; objects and unions end it, because the function
// types of a property belong to the shape and are shared by every object of it. Two slots of
// one type are unified part by part. The union-find sets of function slots are the classes.

import { bug, unreachable } from "../support/assert.ts";
import { type DefId, type Id, IndexVec, type ShapeId, type TyId } from "../support/ids.ts";
import type { UnionDef } from "../types/defs.ts";
import type { TypeInterner } from "../types/interner.ts";

export type SlotId = Id<"Slot">;
/** The slot of a location; null when its type has no function type outside objects. */
export type Slot = SlotId | null;

/** A location as the flows see it. */
export interface Typed {
  readonly ty: TyId;
  readonly slot: Slot;
}

export type SlotNode =
  | { readonly kind: "fn"; readonly params: readonly Slot[]; readonly result: Slot; readonly members: Set<DefId>; open: boolean }
  /** An option, an array, a fixed array, a task or a cell. */
  | { readonly kind: "inner"; readonly inner: Slot }
  | { readonly kind: "tuple"; readonly elems: readonly Slot[] };

export class Slots {
  private readonly nodes = new IndexVec<SlotId, SlotNode>();
  private readonly parents = new IndexVec<SlotId, SlotId>();
  private readonly fields = new Map<ShapeId, ReadonlyMap<string, Typed>>();
  /** Pairs of shapes between which a width coercion has been applied. */
  private readonly widened = new Map<ShapeId, Set<ShapeId>>();

  constructor(readonly types: TypeInterner) {}

  // Creation

  /** A new location of the type. Also makes the locations of the properties of every shape the type contains. */
  make(ty: TyId): Typed {
    return { ty, slot: this.create(ty) };
  }

  private create(id: TyId): Slot {
    const ty = this.types.get(id);
    switch (ty.kind) {
      case "fn": {
        const params = ty.params.map((param) => this.create(param));
        return this.push({ kind: "fn", params, result: this.create(ty.ret), members: new Set(), open: false });
      }
      case "option":
      case "cell":
        return this.wrap(this.create(ty.inner));
      case "array":
      case "fixed":
        return this.wrap(this.create(ty.elem));
      case "task":
        return this.wrap(this.create(ty.result));
      case "cap":
        return this.create(ty.inner);
      case "newtype":
        return this.create(this.types.newtype(ty.def).base);
      case "tuple": {
        const elems = ty.elems.map((elem) => this.create(elem));
        return elems.every((elem) => elem === null) ? null : this.push({ kind: "tuple", elems });
      }
      case "object":
        this.addShape(ty.shape);
        return null;
      case "union":
        for (const { shape } of this.types.unionDef(ty.def).variants) this.addShape(shape);
        return null;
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
      case "view":
      case "noderef":
        return null;
      case "param":
      case "sum":
      case "unitref":
      case "instance":
      case "unitdata":
        return bug(`a type of kind "${ty.kind}" in a monomorphic HIR program`);
      default:
        return unreachable(ty, "type");
    }
  }

  private addShape(shape: ShapeId): void {
    if (this.fields.has(shape)) return;
    const fields = new Map<string, Typed>();
    // Entered before its fields are made: a recursive shape reaches itself.
    this.fields.set(shape, fields);
    for (const field of this.types.shape(shape).fields) fields.set(field.name, this.make(this.types.valueType(field)));
  }

  private wrap(inner: Slot): Slot {
    return inner === null ? null : this.push({ kind: "inner", inner });
  }

  private push(node: SlotNode): SlotId {
    const id = this.nodes.push(node);
    this.parents.push(id);
    return id;
  }

  // Access

  find(slot: SlotId): SlotId {
    let root = slot;
    for (let up = this.parents.get(root); up !== root; up = this.parents.get(root)) root = up;
    for (let at = slot; at !== root; ) {
      const up = this.parents.get(at);
      this.parents.set(at, root);
      at = up;
    }
    return root;
  }

  node(slot: SlotId): SlotNode {
    return this.nodes.get(this.find(slot));
  }

  ids(): Iterable<SlotId> {
    return this.nodes.ids();
  }

  /** Every property location, by shape and then by name, in the order the shapes were met. */
  *allFields(): Iterable<readonly [ShapeId, ReadonlyMap<string, Typed>]> {
    yield* this.fields;
  }

  field(shape: ShapeId, name: string): Typed | null {
    return this.fields.get(shape)?.get(name) ?? null;
  }

  /** The payload of an option, the element of an array, the result of a task, the content of a cell. */
  inner(at: Typed): Typed {
    const ty = this.types.get(this.strip(at.ty));
    const node = at.slot === null ? null : this.node(at.slot);
    const slot = node?.kind === "inner" ? node.inner : null;
    switch (ty.kind) {
      case "option":
      case "cell":
        return { ty: ty.inner, slot };
      case "array":
      case "fixed":
        return { ty: ty.elem, slot };
      case "task":
        return { ty: ty.result, slot };
      default:
        return bug(`a location of kind "${ty.kind}" has no inner location`);
    }
  }

  /** The element locations of a tuple type, or of a fixed array as a tuple. */
  elems(at: Typed): readonly Typed[] | null {
    const ty = this.types.get(this.strip(at.ty));
    if (ty.kind === "fixed") {
      const elem = this.inner(at);
      return Array.from({ length: ty.len }, () => elem);
    }
    if (ty.kind !== "tuple") return null;
    const node = at.slot === null ? null : this.node(at.slot);
    return ty.elems.map((elem, i) => ({ ty: elem, slot: node?.kind === "tuple" ? (node.elems[i] ?? null) : null }));
  }

  /** The parameter and result locations of a function type. */
  signature(at: Typed): { readonly params: readonly Typed[]; readonly result: Typed } {
    const ty = this.types.get(this.strip(at.ty));
    const node = at.slot === null ? null : this.node(at.slot);
    if (ty.kind !== "fn" || node?.kind !== "fn") return bug(`a location of kind "${ty.kind}" is called`);
    return { params: ty.params.map((param, i) => ({ ty: param, slot: node.params[i] ?? null })), result: { ty: ty.ret, slot: node.result } };
  }

  /** The type below newtypes and capacities, which have the slot of what they wrap. */
  private strip(id: TyId): TyId {
    const ty = this.types.get(id);
    if (ty.kind === "newtype") return this.strip(this.types.newtype(ty.def).base);
    return ty.kind === "cap" ? this.strip(ty.inner) : id;
  }

  // Flows

  unify(a: Slot, b: Slot): void {
    if (a === null || b === null) return;
    const [root, other] = [this.find(a), this.find(b)].sort((x, y) => x - y);
    if (root === undefined || other === undefined || root === other) return;
    const into = this.nodes.get(root);
    const from = this.nodes.get(other);
    this.parents.set(other, root);
    if (into.kind === "fn" && from.kind === "fn") {
      for (const member of from.members) into.members.add(member);
      into.open ||= from.open;
      into.params.forEach((param, i) => this.unify(param, from.params[i] ?? null));
      this.unify(into.result, from.result);
    } else if (into.kind === "inner" && from.kind === "inner") this.unify(into.inner, from.inner);
    else if (into.kind === "tuple" && from.kind === "tuple") into.elems.forEach((elem, i) => this.unify(elem, from.elems[i] ?? null));
    else bug(`slots of kind "${into.kind}" and "${from.kind}" are unified`);
  }

  /**
   * A value moves from one location to another. Equal types are unified; a coercion or a
   * narrowing relates the parts the two types have in common, as `HirCoerceKind` and
   * `HirNarrowKind` describe them.
   */
  flow(source: Typed, target: Typed): void {
    const from: Typed = { ty: this.strip(source.ty), slot: source.slot };
    const to: Typed = { ty: this.strip(target.ty), slot: target.slot };
    if (from.ty === to.ty) return this.unify(from.slot, to.slot);
    const a = this.types.get(from.ty);
    const b = this.types.get(to.ty);
    if (b.kind === "option") return this.flow(a.kind === "option" ? this.inner(from) : from, this.inner(to));
    if (a.kind === "option") return this.flow(this.inner(from), to);
    if ((a.kind === "array" || a.kind === "fixed") && (b.kind === "array" || b.kind === "fixed")) return this.flow(this.inner(from), this.inner(to));
    const sources = this.elems(from);
    const targets = this.elems(to);
    if (sources !== null && targets !== null) {
      return sources.forEach((elem, i) => {
        const into = targets[i];
        if (into !== undefined) this.flow(elem, into);
      });
    }
    if (a.kind === "object" && b.kind === "object") return this.widen(a.shape, b.shape);
    if (a.kind === "object" && b.kind === "union") return this.flowMember(a.shape, this.types.unionDef(b.def));
    if (a.kind === "union" && b.kind === "union") for (const { shape } of this.types.unionDef(a.def).variants) this.flowMember(shape, this.types.unionDef(b.def));
    // A union narrowed to an object is one of its members, whose locations are the shape's.
    // No function type is in any other pair: scalars, views and `never`.
  }

  private widen(from: ShapeId, to: ShapeId): void {
    if (from === to) return;
    const done = this.widened.get(from) ?? new Set();
    this.widened.set(from, done);
    if (done.has(to)) return;
    done.add(to);
    for (const [name, target] of this.fields.get(to) ?? []) {
      const source = this.field(from, name);
      if (source !== null) this.flow(source, target);
    }
  }

  /** The member with the tag of the object; a member that is missing was narrowed away. */
  private flowMember(from: ShapeId, union: UnionDef): void {
    if (union.variants.some(({ shape }) => shape === from)) return;
    const field = this.types.fieldOf(from, union.discriminant);
    const ty = field === undefined ? null : this.types.get(field.ty);
    const tag = ty?.kind === "enum" ? this.types.enumDef(ty.def).variants[0] : undefined;
    const member = union.variants.find((variant) => variant.tag === tag);
    if (member !== undefined) this.widen(from, member.shape);
  }

  // Members

  addMember(slot: Slot, def: DefId): void {
    const node = slot === null ? null : this.node(slot);
    if (node?.kind !== "fn") return bug("a function value is in a location of another type");
    node.members.add(def);
  }

  /**
   * Values of the location cross the border of the program. Functions that come in make
   * their class open, and give out results and take arguments; functions that go out are
   * called with arguments from outside. A property of an object can go both ways.
   */
  cross(at: Typed, direction: "in" | "out"): void {
    this.crossing(at, direction, new Set());
  }

  private crossing(at: Typed, direction: "in" | "out", shapes: Set<ShapeId>): void {
    const ty = this.types.get(this.strip(at.ty));
    switch (ty.kind) {
      case "fn": {
        const { params, result } = this.signature(at);
        const node = at.slot === null ? null : this.node(at.slot);
        if (direction === "in" && node?.kind === "fn") node.open = true;
        for (const param of params) this.crossing(param, direction === "in" ? "out" : "in", shapes);
        return this.crossing(result, direction, shapes);
      }
      case "option":
      case "array":
      case "fixed":
      case "task":
      case "cell":
        return this.crossing(this.inner(at), direction, shapes);
      case "tuple":
        return this.elems(at)?.forEach((elem) => this.crossing(elem, direction, shapes));
      case "object":
        return this.crossShape(ty.shape, shapes);
      case "union":
        return this.types.unionDef(ty.def).variants.forEach(({ shape }) => this.crossShape(shape, shapes));
      default:
        // The other kinds contain no function type.
        return;
    }
  }

  private crossShape(shape: ShapeId, shapes: Set<ShapeId>): void {
    if (shapes.has(shape)) return;
    shapes.add(shape);
    for (const field of this.fields.get(shape)?.values() ?? []) {
      this.crossing(field, "in", shapes);
      this.crossing(field, "out", shapes);
    }
  }
}
