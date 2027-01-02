// The types a slot can have, from the type of the slot around it.
//
// Two variants of a union can have a field of one name with different types. The path to the
// field is one path, and which type its slot has is known at run time only. A slot of a path
// then has several types, and a step below it exists when it exists in one of them: the
// order of the variants says nothing.

import { bug, unreachable } from "../support/assert.ts";
import { fromAdjacency, stronglyConnectedComponents } from "../support/graph.ts";
import type { ShapeId, TyId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { Ty } from "../types/ty.ts";
import type { Step } from "./alias-paths.ts";

/** Without options and newtypes, and without repeats; null where nothing is known. */
export type SlotTypes = readonly TyId[] | null;

/** The type whose storage an option, a newtype or a capacity buffer is. */
export function storageType(types: TypeInterner, id: TyId): TyId {
  const ty = types.get(id);
  switch (ty.kind) {
    case "option":
    case "cap":
      return storageType(types, ty.inner);
    case "newtype":
      return storageType(types, types.newtype(ty.def).base);
    default:
      // A value of any other type is stored at its own type.
      return id;
  }
}

/** Whether a value of the type can have the slot. */
export function hasStep(types: TypeInterner, id: TyId, step: Step): boolean {
  const ty = types.get(id);
  switch (step.kind) {
    case "field":
      return ty.kind === "object" || ty.kind === "union" ? typesOfField(types, ty, step.name).length > 0 : ty.kind !== "array" && !isScalar(ty);
    case "tupleField":
      return ty.kind !== "tuple" || step.index < ty.elems.length;
    case "elem":
      return ty.kind !== "object" && ty.kind !== "union" && !isScalar(ty);
    case "keyed":
    case "capture":
    case "length":
    case "presence":
      return true;
    default:
      return unreachable(step, "step");
  }
}

/** The types of the slot a step leads to. A type without the slot adds none. */
export function typesBelow(types: TypeInterner, at: SlotTypes, step: Exclude<Step, { readonly kind: "capture" }>): SlotTypes {
  const out = new Set<TyId>();
  for (const id of at ?? []) {
    if (!hasStep(types, id, step)) continue;
    const found = typesInside(types, types.get(id), step);
    if (found === null) return null;
    for (const ty of found) out.add(storageType(types, ty));
  }
  return out.size === 0 ? null : [...out];
}

function typesInside(types: TypeInterner, ty: Ty, step: Exclude<Step, { readonly kind: "capture" }>): SlotTypes {
  switch (step.kind) {
    case "length":
    case "presence":
      return null;
    case "elem": {
      if (ty.kind === "array" || ty.kind === "fixed") return [ty.elem];
      const elems = ty.kind === "tuple" ? new Set(ty.elems.map((elem) => storageType(types, elem))) : new Set<TyId>();
      return elems.size === 1 ? [...elems] : null;
    }
    case "tupleField": {
      const elem = ty.kind === "tuple" ? ty.elems[step.index] : undefined;
      return elem === undefined ? null : [elem];
    }
    case "field":
      return ty.kind === "object" || ty.kind === "union" ? typesOfField(types, ty, step.name) : null;
    case "keyed": {
      const field = ty.kind === "object" ? types.shape(ty.shape).fields[0] : undefined;
      return field === undefined ? null : [field.ty];
    }
    default:
      return unreachable(step, "step");
  }
}

function typesOfField(types: TypeInterner, ty: Extract<Ty, { readonly kind: "object" | "union" }>, name: string): readonly TyId[] {
  const shapes: readonly ShapeId[] = ty.kind === "object" ? [ty.shape] : types.unionDef(ty.def).variants.map(({ shape }) => shape);
  return shapes.flatMap((shape) => types.fieldOf(shape, name)?.ty ?? []);
}

function isScalar({ kind }: Ty): boolean {
  return kind === "int" || kind === "float" || kind === "bool" || kind === "str" || kind === "enum";
}

/** The storage types a value of the type has inside it, at one step. */
function partsOf(types: TypeInterner, ty: Ty): readonly TyId[] {
  const fieldsOf = (shape: ShapeId): readonly TyId[] => types.shape(shape).fields.map((field) => storageType(types, field.ty));
  switch (ty.kind) {
    case "object":
      return fieldsOf(ty.shape);
    case "union":
      return types.unionDef(ty.def).variants.flatMap(({ shape }) => fieldsOf(shape));
    case "array":
    case "fixed":
      return [storageType(types, ty.elem)];
    case "tuple":
      return ty.elems.map((elem) => storageType(types, elem));
    default:
      // What a function value captures is not in its type.
      return [];
  }
}

/** The sets of types that contain each other: a value of each can have one of every other inside it. */
export class TypeGroups {
  private readonly groups = new Map<TyId, number>();
  private count = 0;

  constructor(private readonly types: TypeInterner) {}

  of(id: TyId): number {
    return this.groups.get(id) ?? this.add(id);
  }

  /** A type with a group has one for everything inside it, so a type without one is in no cycle with it. */
  private add(id: TyId): number {
    const found = new Map([[id, 0]]);
    const inside: number[][] = [];
    for (const ty of found.keys()) {
      const next: number[] = [];
      for (const part of partsOf(this.types, this.types.get(ty))) {
        if (this.groups.has(part)) continue;
        if (!found.has(part)) found.set(part, found.size);
        next.push(found.get(part) ?? bug("a type has no number"));
      }
      inside.push(next);
    }
    const ids = [...found.keys()];
    for (const { nodes } of stronglyConnectedComponents(fromAdjacency(inside))) {
      for (const node of nodes) this.groups.set(ids[node] ?? bug("a number has no type"), this.count);
      this.count++;
    }
    return this.groups.get(id) ?? bug("a type has no group");
  }
}
