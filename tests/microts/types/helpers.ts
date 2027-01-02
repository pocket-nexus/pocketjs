import type { DefId, FileId, ShapeId, SumId, TyId, UnitId } from "../../../microts/compiler/support/ids.ts";
import { idOf } from "../../../microts/compiler/support/ids.ts";
import { Span } from "../../../microts/compiler/support/span.ts";
import type { FieldDef } from "../../../microts/compiler/types/defs.ts";
import type { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import type { LiteralValue, ShapeDecl } from "../../../microts/compiler/types/keys.ts";

/** A required, writable field. */
export function field(name: string, ty: TyId, flags: { optional?: boolean; readonly?: boolean } = {}): FieldDef {
  return { name, ty, optional: flags.optional ?? false, readonly: flags.readonly ?? false };
}

export function optional(name: string, ty: TyId): FieldDef {
  return field(name, ty, { optional: true });
}

export function object(t: TypeInterner, fields: readonly FieldDef[], name?: string): TyId {
  return t.object(t.internShape(fields, name === undefined ? {} : { name }));
}

export function literals(t: TypeInterner, ...variants: LiteralValue[]): TyId {
  return t.enumOf(t.internEnum(variants));
}

/** A member of a union over `kind`. */
export function variant(t: TypeInterner, tag: LiteralValue, ...fields: FieldDef[]): { tag: LiteralValue; shape: ShapeId } {
  return { tag, shape: t.internShape([field("kind", literals(t, tag)), ...fields]) };
}

/** A declaration at offset `at` of the first file. */
export function decl(name: string, args: readonly TyId[] = [], at = 0): ShapeDecl {
  return { kind: "type", name, span: Span.of(idOf<FileId>(0), at, at + 1), args };
}

/** The declaration of a class at offset `at` of the first file. */
export function classDecl(name: string, args: readonly TyId[] = [], at = 0): ShapeDecl {
  return { ...decl(name, args, at), kind: "class" };
}

/** The type of the instances of a class. */
export function instance(t: TypeInterner, of: ShapeDecl, fields: readonly FieldDef[]): TyId {
  const id = t.reserveShape(of);
  t.defineShape(id, fields);
  return t.object(id);
}

/** A declared type that mentions itself. */
export function recursive(
  t: TypeInterner,
  name: string,
  fields: (self: TyId) => readonly FieldDef[],
  args: readonly TyId[] = [],
): TyId {
  const id = t.reserveShape(decl(name, args));
  const self = t.object(id);
  t.defineShape(id, fields(self));
  return self;
}

export function def(n: number): DefId {
  return idOf<DefId>(n);
}

export function sumId(n: number): SumId {
  return idOf<SumId>(n);
}

export function unitId(n: number): UnitId {
  return idOf<UnitId>(n);
}
