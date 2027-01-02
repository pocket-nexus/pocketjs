/**
 * The nominal types of the output: one struct per shape, one enum per literal set, one
 * tagged union per discriminated union, one newtype per newtype, for every type a program
 * uses. The input types are first-order; `lower/types.ts` makes them.
 *
 * **Names.** A type has the first name the source declares for it, otherwise a name made
 * from the first location it is found at (`<Function><Local>`, `<Global>`,
 * `<Owner><Field>`). All nominal types and sums share one namespace. Within one batch the
 * declared names are given first, so an anonymous type never takes the name of a declared
 * one. A collision gets a number in the order of discovery, which is program order.
 *
 * **Boxes.** A field is stored behind a box when it holds a value of its own struct inline
 * (not through an array). Structs are taken in the order of the table and fields in
 * declaration order, and a cycle that an earlier box broke needs no second one. A cycle
 * that runs through a sum is broken at the field of the sum.
 */

import { unreachable } from "../support/assert.ts";
import type { EnumId, NewtypeId, ShapeId, SumId, TyId, UnionId } from "../support/ids.ts";
import type { MirBuilder } from "../mir/builder.ts";
import type { NominalTypes, StructDef, SumDef } from "../mir/nodes.ts";
import { RESERVED_TYPE_NAMES } from "../mir/print.ts";
import type { TypeInterner } from "../types/interner.ts";
import { distinctNames, literalName, pascalCase, UniqueNames } from "./names.ts";

type Nominal =
  | { readonly kind: "struct"; readonly shape: ShapeId }
  | { readonly kind: "enum"; readonly def: EnumId }
  | { readonly kind: "union"; readonly def: UnionId }
  | { readonly kind: "newtype"; readonly def: NewtypeId }
  | { readonly kind: "sum"; readonly id: SumId };

/** A type without a layout yet. */
interface Unnamed {
  readonly nominal: Nominal;
  /** The name the source gives; null for an anonymous type. */
  readonly declared: string | null;
  /** The name from the location. */
  readonly hint: string;
}

export class NominalLayouts {
  private readonly names = new UniqueNames(RESERVED_TYPE_NAMES);
  private readonly seen = new Set<TyId>();
  private unnamed: Unnamed[] = [];

  constructor(private readonly b: MirBuilder) {}

  private get types(): TypeInterner {
    return this.b.interner;
  }

  /**
   * Finds the nominal types a type is built from. `hint` is the Pascal-case name of the
   * location that has the type. Every shape below the type is defined.
   */
  reach(root: TyId, hint: string): void {
    const pending: [TyId, string][] = [[root, hint]];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const [id, at] = next;
      if (this.seen.has(id)) continue;
      this.seen.add(id);
      // The last entry is taken first, so the parts are visited in their order.
      pending.push(...[...this.parts(id, at)].reverse());
    }
  }

  /** A sum is named with the types found in the same batch. */
  addSum(id: SumId, hint: string): void {
    this.unnamed.push({ nominal: { kind: "sum", id }, declared: null, hint });
  }

  /** Names what was found since the last call and enters it into the tables of the program. */
  settle(): void {
    const batch = this.unnamed;
    this.unnamed = [];
    const declared = batch.filter((entry) => entry.declared !== null);
    const derived = batch.filter((entry) => entry.declared === null);
    for (const { nominal, declared: name, hint } of [...declared, ...derived]) this.define(nominal, this.names.issue(name ?? hint));
  }

  /** The types directly below a type, each with its hint; records the type itself when it is nominal. */
  private parts(id: TyId, hint: string): readonly [TyId, string][] {
    const t = this.types;
    const ty = t.get(id);
    switch (ty.kind) {
      case "object": {
        const { names, decl } = t.shape(ty.shape);
        const name = this.found({ kind: "struct", shape: ty.shape }, names[0] ?? decl?.name ?? null, hint);
        // The fields of a shape are sorted by name; the declaration order reads better in hints.
        return t.shape(ty.shape).declOrder.flatMap((field): [TyId, string][] => {
          const fieldTy = t.fieldType(id, field);
          return fieldTy === undefined ? [] : [[fieldTy, name + pascalCase(field)]];
        });
      }
      case "union": {
        const { variants, names } = t.unionDef(ty.def);
        const name = this.found({ kind: "union", def: ty.def }, names[0] ?? null, hint);
        return variants.map(({ tag, shape }): [TyId, string] => [t.object(shape), name + pascalCase(literalName(tag))]);
      }
      case "enum":
        this.found({ kind: "enum", def: ty.def }, t.enumDef(ty.def).names[0] ?? null, hint);
        return [];
      case "newtype": {
        const { name, base } = t.newtype(ty.def);
        this.found({ kind: "newtype", def: ty.def }, name, hint);
        return [[base, name]];
      }
      case "array":
      case "fixed":
        return [[ty.elem, hint]];
      case "option":
      case "cap":
      case "cell":
        return [[ty.inner, hint]];
      case "task":
        return [[ty.result, hint]];
      case "tuple":
        return ty.elems.map((elem, i): [TyId, string] => [elem, `${hint}${i}`]);
      case "error":
      case "never":
      case "unit":
      case "null":
      case "bool":
      case "int":
      case "usize":
      case "float":
      case "str":
      case "view":
      case "noderef":
      case "param":
      case "fn":
      case "sum":
      case "unitref":
      case "instance":
      case "unitdata":
        return [];
      default:
        return unreachable(ty, "type");
    }
  }

  private found(nominal: Nominal, declared: string | null, hint: string): string {
    // The frontend names an anonymous part of a recursive type with a path, `Expr.neg`.
    const name = declared === null ? null : declared.includes(".") ? pascalCase(declared) : declared;
    this.unnamed.push({ nominal, declared: name, hint });
    return name ?? hint;
  }

  private define(nominal: Nominal, name: string): void {
    const { b, types } = this;
    switch (nominal.kind) {
      case "struct":
        b.addStructOf(nominal.shape, name);
        return;
      case "enum":
        b.addEnum({ def: nominal.def, name, variantNames: distinctNames(types.enumDef(nominal.def).variants.map(literalName)) });
        return;
      case "union":
        b.addUnion({ def: nominal.def, name, variantNames: distinctNames(types.unionDef(nominal.def).variants.map(({ tag }) => literalName(tag))) });
        return;
      case "newtype":
        b.addNewtype({ def: nominal.def, name });
        return;
      case "sum": {
        const { sums } = b.types;
        sums.set(nominal.id, { ...sums.get(nominal.id), name });
        return;
      }
      default:
        return unreachable(nominal, "nominal type");
    }
  }
}

// ------------------------------------------------------------------------------------
// Boxes
// ------------------------------------------------------------------------------------

/** Decides the boxed fields, once every struct and sum of the program is in its table. */
export function assignBoxes(types: TypeInterner, nominal: NominalTypes): void {
  const inline = new InlineStorage(types, nominal);
  for (const [shape, def] of [...nominal.structs]) {
    const owner = types.object(shape);
    let current: StructDef = def;
    for (const { name, ty } of def.fields) {
      if (!inline.holds(ty, owner, "not through sums")) continue;
      current = { ...current, fields: current.fields.map((field) => (field.name === name ? { ...field, boxed: true } : field)) };
      nominal.structs.set(shape, current);
    }
  }
  for (const [id, sum] of [...nominal.sums.entries()]) {
    let current: SumDef = sum;
    for (const variant of sum.variants) {
      for (const { name, ty } of variant.fields) {
        if (!inline.holds(ty, types.sum(id), "through sums")) continue;
        current = {
          ...current,
          variants: current.variants.map((v) => (v.name === variant.name ? { ...v, fields: v.fields.map((f) => (f.name === name ? { ...f, boxed: true } : f)) } : v)),
        };
        nominal.sums.set(id, current);
      }
    }
  }
}

/** What a value stores without an indirection; it reads the boxes the tables have so far. */
class InlineStorage {
  constructor(
    private readonly types: TypeInterner,
    private readonly nominal: NominalTypes,
  ) {}

  /** Whether a value of the type `from` stores one of the type `target` inline. */
  holds(from: TyId, target: TyId, mode: "through sums" | "not through sums"): boolean {
    const seen = new Set([from]);
    // The iteration visits the entries that are added while it runs.
    for (const id of seen) {
      if (id === target) return true;
      if (mode === "not through sums" && this.types.get(id).kind === "sum") continue;
      for (const part of this.parts(id)) seen.add(part);
    }
    return false;
  }

  private parts(id: TyId): readonly TyId[] {
    const { types: t, nominal } = this;
    const ty = t.get(id);
    switch (ty.kind) {
      case "object":
        return nominal.structs.get(ty.shape).fields.flatMap((field) => (field.boxed ? [] : [field.ty]));
      case "sum":
        return nominal.sums.get(ty.def).variants.flatMap(({ fields }) => fields.flatMap((field) => (field.boxed ? [] : [field.ty])));
      case "union":
        return t.unionDef(ty.def).variants.map(({ shape }) => t.object(shape));
      case "newtype":
        return [t.newtype(ty.def).base];
      case "option":
        return [ty.inner];
      case "fixed":
        return [ty.elem];
      case "tuple":
        return ty.elems;
      case "cap": {
        // A buffer with a capacity stores its elements inline.
        const elem = t.elementType(ty.inner);
        return elem === undefined ? [] : [elem];
      }
      case "array":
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
      case "fn":
      case "cell":
      case "view":
      case "noderef":
      case "task":
      case "param":
      case "unitref":
      case "instance":
      case "unitdata":
        return [];
      default:
        return unreachable(ty, "type");
    }
  }
}
