// What the interpreter asks about types: layouts, default values, literals of enums, and
// the values of constants.

import { bug, unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import { OWNED_REPR, TypeFacts } from "../types/facts.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { LiteralValue } from "../types/keys.ts";
import { expectKind, type Ty } from "../types/ty.ts";
import { intSpec, roundFloat, wrapInt } from "./interp-num.ts";
import { NONE, seq, some, UNIT, type Value } from "./interp-value.ts";
import type { ConstTree, MirConst, MirProgram, StructField, SumField } from "./nodes.ts";
import { unionMember } from "./place.ts";

/** The slot of the one instance of a singleton unit. */
export const SINGLETON_SLOT = 0;

export class ValueTypes {
  private readonly facts: TypeFacts;

  constructor(
    readonly program: MirProgram,
    readonly interner: TypeInterner,
  ) {
    const fields = ({ variants }: { readonly variants: readonly { readonly fields: readonly { readonly ty: TyId }[] }[] }) =>
      variants.flatMap((variant) => variant.fields.map((field) => field.ty));
    this.facts = new TypeFacts(interner, OWNED_REPR, { fields: (id) => fields(program.types.sums.get(id)) });
  }

  get(ty: TyId): Ty {
    return this.interner.get(ty);
  }

  /** Copying the bits of a value gives a second valid value. */
  copyable(ty: TyId): boolean {
    return this.facts.copy(ty);
  }

  /** The element type of an array, a fixed array or an array with a capacity. */
  elementOf(ty: TyId): TyId {
    return this.interner.elementType(ty) ?? bug(`a type of the kind "${this.get(ty).kind}" has no elements`);
  }

  /** The declared capacity of a type; null for one without. */
  capacityOf(ty: TyId): number | null {
    const def = this.get(ty);
    return def.kind === "cap" ? def.capacity : null;
  }

  structFields(ty: TyId): readonly StructField[] {
    const { shape } = expectKind(this.get(ty), "object");
    return this.program.types.structs.get(shape).fields;
  }

  /** The struct of one member of a union. */
  memberOf(union: TyId, variant: string): TyId {
    const { def } = expectKind(this.get(union), "union");
    return unionMember(this.interner, this.program.types, def, variant) ?? bug(`a union has no variant "${variant}"`);
  }

  sumFields(sum: TyId, name: string): readonly SumField[] {
    const { def } = expectKind(this.get(sum), "sum");
    const variant = this.program.types.sums.get(def).variants.find((candidate) => candidate.name === name);
    return (variant ?? bug(`a sum has no variant "${name}"`)).fields;
  }

  /** The literal a variant of an enum type stands for. */
  literal(ty: TyId, variant: number): LiteralValue {
    const { def } = expectKind(this.get(ty), "enum");
    return this.interner.enumDef(def).variants[variant] ?? bug(`an enum has no variant ${variant}`);
  }

  /** An exact integer, such as a length or a position, as a value of an integer type. */
  int(value: number, ty: TyId): Value {
    const def = this.get(ty);
    return wrapInt(value, intSpec(def) ?? bug(`an integer of the type kind "${def.kind}"`));
  }

  /** `TypeFacts.defaultable` says which types have a default value. */
  defaultOf(id: TyId): Value {
    const ty = this.get(id);
    switch (ty.kind) {
      case "unit":
      case "null":
        return UNIT;
      case "bool":
        return false;
      case "int":
      case "usize":
        return this.int(0, id);
      case "float":
        return 0;
      case "str":
        return "";
      case "enum":
        return { kind: "enum", variant: 0 };
      case "newtype":
        return { kind: "newtype", value: this.defaultOf(this.interner.newtype(ty.def).base) };
      case "array":
        return seq([]);
      case "fixed": {
        const value = this.defaultOf(ty.elem);
        return seq(Array.from({ length: ty.len }, () => value));
      }
      case "tuple":
        return seq(ty.elems.map((elem) => this.defaultOf(elem)));
      case "option":
        return NONE;
      case "cap":
        return this.defaultOf(ty.inner);
      case "object":
        return { kind: "struct", fields: new Map(this.structFields(id).map((field) => [field.name, this.defaultOf(field.ty)])) };
      case "union": {
        const variant = this.program.types.unions.get(ty.def).variantNames[0] ?? bug("a union has no variant");
        return { kind: "union", variant, member: this.defaultOf(this.memberOf(id, variant)) };
      }
      case "error":
      case "never":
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
        return bug(`a type of the kind "${ty.kind}" has no default value`);
      default:
        return unreachable(ty, "type");
    }
  }

  constant(value: MirConst, id: TyId): Value {
    const ty = this.get(id);
    switch (value.kind) {
      case "bool":
        return value.value;
      case "str":
        return value.value.toWellFormed();
      case "int":
        return wrapInt(value.value, intSpec(ty) ?? bug(`an integer constant of the type kind "${ty.kind}"`));
      case "float":
        return roundFloat(value.value, ty);
      case "unit":
        return UNIT;
      case "none":
        return NONE;
      case "enum":
        return { kind: "enum", variant: value.variant };
      case "singleton":
        return { kind: "unitref", unit: expectKind(ty, "unitref").unit, slot: SINGLETON_SLOT };
      default:
        return unreachable(value, "constant");
    }
  }

  /**
   * The value of a constant tree. The type decides how an aggregate is read: the items
   * are the elements of a sequence, the fields of a struct in the order of its
   * `StructDef`, the fields of the sum variant that `variant` names, or one tree: the
   * struct of the union member that `variant` names, or the content of a present option or
   * of a newtype. This is the form of the aggregates of an rvalue.
   */
  tree(tree: ConstTree, id: TyId): Value {
    if (tree.kind === "scalar") return this.constant(tree.value, id);
    const { items, variant } = tree;
    const ty = this.get(id);
    const each = (types: readonly TyId[]): readonly Value[] => {
      if (types.length !== items.length) return bug(`a constant of ${items.length} parts has a type with ${types.length}`);
      // The two lists have one length.
      return items.map((item, i) => this.tree(item, types[i] as TyId));
    };
    const fields = (layout: readonly { readonly name: string; readonly ty: TyId }[]) => {
      const values = each(layout.map((field) => field.ty));
      return new Map(layout.map(({ name }, i) => [name, values[i] as Value]));
    };
    const named = variant ?? "";
    switch (ty.kind) {
      case "array":
      case "fixed":
      case "cap": {
        const elem = this.elementOf(id);
        return seq(each(items.map(() => elem)));
      }
      case "tuple":
        return seq(each(ty.elems));
      case "object":
        return { kind: "struct", fields: fields(this.structFields(id)) };
      case "union":
        return { kind: "union", variant: named, member: each([this.memberOf(id, named)])[0] as Value };
      case "sum":
        return { kind: "sum", variant: named, fields: fields(this.sumFields(id, named)) };
      case "option":
        return some(each([ty.inner])[0] as Value);
      case "newtype":
        return { kind: "newtype", value: each([this.interner.newtype(ty.def).base])[0] as Value };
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
        return bug(`a constant of several parts has a type of the kind "${ty.kind}"`);
      default:
        return unreachable(ty, "type");
    }
  }
}
