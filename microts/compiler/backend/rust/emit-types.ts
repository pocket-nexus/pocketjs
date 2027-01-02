// Types of the output. The table in engine/microts-next/src/lib.rs lists the representations.

import { bug, unreachable } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import type { Binding, MirFn } from "../../mir/nodes.ts";
import type { Ty, TyKind } from "../../types/ty.ts";
import { expectKind } from "../../types/ty.ts";
import type { Type } from "./ast.ts";
import { arg, lit, ty as rust } from "./build.ts";
import type { EmitContext } from "./emit-context.ts";
import { known } from "./emit-names.ts";
import { RUNTIME } from "./runtime-abi.ts";

/** The traits of `core` and those of the runtime crate are implemented for tuples up to this length. */
const MAX_TUPLE = 12;

/** A tuple that is longer than Rust's traits allow is declared as a struct without field names. */
export function isWideTuple(ty: Ty): boolean {
  return ty.kind === "tuple" && ty.elems.length > MAX_TUPLE;
}

/** The type of a value, a field or an element. */
export function valueType(cx: EmitContext, id: TyId): Type {
  const ty = cx.types.get(id);
  switch (ty.kind) {
    case "never":
      return rust.path("core::convert::Infallible");
    case "unit":
    case "null":
      return rust.unit;
    case "bool":
      return rust.bool;
    case "int":
      return rust[`${ty.signed ? "i" : "u"}${ty.bits}`];
    case "usize":
      return rust.usize;
    case "float":
      return ty.bits === 32 ? rust.f32 : rust.f64;
    case "str":
      cx.prelude.add("String");
      return rust.path("String");
    case "array":
      cx.prelude.add("Vec");
      return rust.path("Vec", valueType(cx, ty.elem));
    case "fixed":
      return rust.array(valueType(cx, ty.elem), ty.len);
    case "tuple":
      if (isWideTuple(ty)) return rust.path(nominalName(cx, id));
      return ty.elems.length === 0 ? rust.unit : rust.tuple(...ty.elems.map((elem) => valueType(cx, elem)));
    case "option": {
      const inner = valueType(cx, ty.inner);
      return rust.option(cx.boxedOption(id) ? boxOf(cx, inner) : inner);
    }
    case "cap": {
      const capacity = arg.constant(lit.int(ty.capacity));
      const elem = cx.types.elementType(ty.inner);
      return elem === undefined ? rust.path(RUNTIME.capString, capacity) : rust.path(RUNTIME.capVec, valueType(cx, elem), capacity);
    }
    case "object":
    case "enum":
    case "union":
    case "newtype":
    case "sum":
      return rust.path(nominalName(cx, id));
    case "unitref":
      // The reference of a singleton carries no data.
      return cx.program.units.get(ty.unit).storage.kind === "singleton" ? rust.unit : laterWave(ty);
    case "error":
    case "fn":
    case "cell":
    case "view":
    case "noderef":
    case "task":
    case "param":
    case "instance":
    case "unitdata":
      return laterWave(ty);
    default:
      return unreachable(ty, "type");
  }
}

/** What a reference to a value of the type points to: `str` and `[T]` for strings and arrays. */
function lentType(cx: EmitContext, id: TyId): Type {
  const ty = cx.types.get(id);
  if (ty.kind === "str") return rust.str;
  if (ty.kind === "array") return rust.slice(valueType(cx, ty.elem));
  return storedType(cx, id);
}

/** The type of a place: that of a value, or the storage of a unit instance. */
function storedType(cx: EmitContext, id: TyId): Type {
  const ty = cx.types.get(id);
  return ty.kind === "unitdata" ? rust.path(cx.names.storage(ty.unit)) : valueType(cx, id);
}

/** The type of a local or parameter. */
export function boundType(cx: EmitContext, id: TyId, binding: Binding, lifetime: string | null = null): Type {
  switch (binding) {
    case "value":
      return valueType(cx, id);
    case "ref":
      return rust.ref(lentType(cx, id), lifetime);
    case "mut":
      return rust.refMut(storedType(cx, id), lifetime);
    default:
      return unreachable(binding, "binding");
  }
}

/** Null for a function that returns no value. The reference of a singleton carries none either. */
export function returnType(cx: EmitContext, { ret, retRef }: Pick<MirFn, "ret" | "retRef">, lifetime: string | null): Type | null {
  if (retRef !== null) return boundType(cx, ret, "ref", lifetime);
  if (cx.types.get(ret).kind === "never") return rust.never;
  const type = valueType(cx, ret);
  return type.kind === "unit" ? null : type;
}

/** The name of a struct, enum, union, newtype, sum or wide tuple. The output then declares it. */
export function nominalName(cx: EmitContext, id: TyId): string {
  cx.nominal.add(id);
  const ty = cx.types.get(id);
  switch (ty.kind) {
    case "object":
      return cx.names.struct(ty.shape);
    case "enum":
      return cx.names.enum(ty.def);
    case "union":
      return cx.names.union(ty.def).type;
    case "newtype":
      return cx.names.newtype(ty.def);
    case "sum":
      return cx.names.sum(ty.def).type;
    case "tuple":
      return cx.names.tuple(id, ty.elems.length);
    default:
      return bug(`a type of the kind "${ty.kind}" has no declaration`, { pass: "emit-rust" });
  }
}

export function enumVariant(cx: EmitContext, id: TyId, index: number): string {
  const { def } = expectKind(cx.types.get(id), "enum");
  return `${nominalName(cx, id)}::${cx.names.enumVariant(def, index)}`;
}

/** The path of a member of a union or a variant of a sum, by its name in the layout. */
export function variantPath(cx: EmitContext, id: TyId, variant: string): string {
  const ty = cx.types.get(id);
  const names = ty.kind === "sum" ? cx.names.sum(ty.def) : cx.names.union(expectKind(ty, "union").def);
  return `${nominalName(cx, id)}::${known(names.variants.get(variant), "variant", variant)}`;
}

/** The field of a variant of a sum. */
export function sumField(cx: EmitContext, id: TyId, variant: string, field: string): string {
  const names = cx.names.sum(expectKind(cx.types.get(id), "sum").def);
  return known(known(names.fields.get(variant), "variant", variant).get(field), "field", field);
}

export function boxOf(cx: EmitContext, inner: Type): Type {
  cx.prelude.add("Box");
  return rust.path("Box", inner);
}

/** Kinds that are left in a program when a pass of another wave did not run, and those that wave gives a form. */
function laterWave(ty: Ty): never {
  const kind: TyKind = ty.kind;
  return bug(`the Rust emitter has no form for a type of the kind "${kind}"`, { pass: "emit-rust" });
}
