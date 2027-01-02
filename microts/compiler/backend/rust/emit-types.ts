// Types of the output. The table in engine/microts-next/src/lib.rs lists the representations.

import { bug, unreachable } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import type { Binding, MirFn } from "../../mir/nodes.ts";
import type { Ty, TyKind } from "../../types/ty.ts";
import { expectKind } from "../../types/ty.ts";
import type { Expr, Type } from "./ast.ts";
import { arg, call, lit, ty as rust } from "./build.ts";
import type { EmitContext } from "./emit-context.ts";
import { known } from "./emit-names.ts";
import type { FieldStorage, LinkGroup } from "./link-groups.ts";
import { MAX_TUPLE, RUNTIME } from "./runtime-abi.ts";
import { cappedType, lentType, ownedType } from "./text-forms.ts";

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
      return ownedType;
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
      return rust.option(cx.boxedOption(id) ? rust.path(RUNTIME.link, inner, rust.path(linksName(cx, cx.links.ofOption(id)))) : inner);
    }
    case "cap": {
      const elem = cx.types.elementType(ty.inner);
      return elem === undefined ? cappedType(lit.int(ty.capacity)) : rust.path(RUNTIME.capVec, valueType(cx, elem), arg.constant(lit.int(ty.capacity)));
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

/** A reference to a value of the type for reading. That to an array is a slice. */
function readType(cx: EmitContext, id: TyId, lifetime: string | null): Type {
  const ty = cx.types.get(id);
  if (ty.kind === "str") return lentType(lifetime);
  return rust.ref(ty.kind === "array" ? rust.slice(valueType(cx, ty.elem)) : storedType(cx, id), lifetime);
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
      return readType(cx, id, lifetime);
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
    case "error":
    case "never":
    case "unit":
    case "null":
    case "bool":
    case "int":
    case "usize":
    case "float":
    case "str":
    case "array":
    case "fixed":
    case "option":
    case "cap":
    case "fn":
    case "cell":
    case "view":
    case "noderef":
    case "task":
    case "param":
    case "unitref":
    case "instance":
    case "unitdata":
      return bug(`a type of the kind "${ty.kind}" has no declaration`, { pass: "emit-rust" });
    default:
      return unreachable(ty, "type");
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

/** The type of a field of a struct, or of a variant of a sum. `owner` is the struct or the sum. */
export function fieldType(cx: EmitContext, owner: TyId, field: { readonly ty: TyId; readonly boxed: boolean }): Type {
  const stored = valueType(cx, field.ty);
  const storage = cx.links.storage(owner, field);
  if (storage.kind === "plain") return stored;
  return rust.path(storage.kind === "link" ? RUNTIME.link : RUNTIME.nest, stored, rust.path(linksName(cx, storage.group)));
}

/** A value as the field stores it. */
export function wrapped({ kind }: FieldStorage, value: Expr): Expr {
  return kind === "plain" ? value : call(kind === "link" ? RUNTIME.newLink : RUNTIME.newNest, value);
}

/** The struct with the lists of a group of types that hold each other. The output then declares it. */
export function linksName(cx: EmitContext, group: LinkGroup): string {
  cx.linked.add(group);
  const [owner = bug("a group without an owner")] = group.owners;
  return cx.names.links(group, nominalName(cx, owner));
}

/** Kinds that are left in a program when a pass of another wave did not run, and those that wave gives a form. */
function laterWave(ty: Ty): never {
  const kind: TyKind = ty.kind;
  return bug(`the Rust emitter has no form for a type of the kind "${kind}"`, { pass: "emit-rust" });
}
