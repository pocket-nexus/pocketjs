// Definitions that types refer to by id, and the tables that own them. A table finds an
// existing definition by its identity (keys.ts) and keeps what the first declaration
// said about presentation: field order, variant order, names.

import { assert, bug } from "../support/assert.ts";
import { type AnyId, type EnumId, IndexVec, type NewtypeId, type ShapeId, type TyId, type UnionId } from "../support/ids.ts";
import { Interner } from "../support/intern.ts";
import type { Span } from "../support/span.ts";
import {
  compareLiterals,
  compareText,
  enumWords,
  type LiteralValue,
  newtypeWords,
  nominalShapeWords,
  type ShapeDecl,
  shapeWords,
  sortLiterals,
  type SymOf,
  unionWords,
  type Words,
  wordOps,
} from "./keys.ts";

export interface FieldDef {
  /**
   * In the shape of a class a name that starts with `#` is a private name. It is a field like
   * any other for the storage, and no property: nothing that enumerates properties sees it.
   */
  readonly name: string;
  /** For an optional field the type without `undefined`; the value's type is `option(ty)`. */
  readonly ty: TyId;
  readonly optional: boolean;
  readonly readonly: boolean;
}

export interface ShapeDef {
  readonly id: ShapeId;
  /** Sorted by name. */
  readonly fields: readonly FieldDef[];
  /** Field names in the order of the first declaration. */
  readonly declOrder: readonly string[];
  /** Every alias or interface name that denoted the shape, in first-seen order. */
  readonly names: readonly string[];
  readonly origin: readonly Span[];
  /**
   * Present exactly when the shape is nominal: the declaration identifies it instead of its
   * structure, so its fields may mention it. Every class is nominal. Whether a value of a
   * shape stores another one of it is a separate question: `TypeFacts.recursive`.
   */
  readonly decl?: ShapeDecl;
}

export interface EnumDef {
  readonly id: EnumId;
  /** In the order of the first declaration, without duplicates. */
  readonly variants: readonly LiteralValue[];
  readonly names: readonly string[];
}

export interface UnionVariant {
  readonly tag: LiteralValue;
  readonly shape: ShapeId;
}

export interface UnionDef {
  readonly id: UnionId;
  readonly discriminant: string;
  /** In the order of the first declaration (see `TypeInterner.internUnion`). Tags are distinct. */
  readonly variants: readonly UnionVariant[];
  readonly names: readonly string[];
}

export type NewtypeUnit = "px" | "deg" | "ms" | "color" | "style";

export interface NewtypeDef {
  readonly id: NewtypeId;
  readonly name: string;
  readonly base: TyId;
  readonly unit?: NewtypeUnit;
}

export interface ShapeMeta {
  readonly name?: string;
  readonly origin?: Span;
}

/** Entries found by identity. `D` may be mutable: only its key is fixed. */
export class DefTable<I extends AnyId, D> {
  private readonly ids = new Interner<Words, I>(wordOps);
  // Grows together with `ids`, so an id names the same position in both.
  private readonly defs = new IndexVec<I, D>();

  get size(): number {
    return this.defs.length;
  }

  intern(key: Words, make: (id: I) => D): I {
    const id = this.ids.intern(key);
    if (!this.defs.has(id)) this.defs.push(make(id));
    return id;
  }

  get(id: I): D {
    return this.defs.get(id);
  }
}

interface ShapeEntry {
  readonly names: string[];
  readonly origin: Span[];
  /** Absent for a shape that is identified by its structure. */
  readonly decl: ShapeDecl | undefined;
  /** Absent between `reserve` and `define`. Shares the two arrays above. */
  def: ShapeDef | undefined;
  /** Calls `define`, when something asks for the fields before the owner of the declaration got to it. */
  complete: (() => void) | undefined;
}

export class ShapeTable {
  private readonly table = new DefTable<ShapeId, ShapeEntry>();

  constructor(private readonly sym: SymOf) {}

  intern(fields: readonly FieldDef[], meta: ShapeMeta): ShapeId {
    const sorted = sortFields(fields);
    const id = this.table.intern(shapeWords(sorted, this.sym), (id) => {
      const entry: ShapeEntry = { names: [], origin: [], decl: undefined, def: undefined, complete: undefined };
      entry.def = makeShape(id, entry, sorted, fields);
      return entry;
    });
    this.annotate(id, meta);
    return id;
  }

  reserve({ kind, name, span, args }: ShapeDecl, complete: (() => void) | undefined): ShapeId {
    const decl: ShapeDecl = { kind, name, span, args: [...args] };
    const id = this.table.intern(nominalShapeWords(decl, this.sym), () => ({ names: [], origin: [], decl, def: undefined, complete }));
    this.annotate(id, { name, origin: span });
    return id;
  }

  define(id: ShapeId, fields: readonly FieldDef[]): void {
    const entry = this.table.get(id);
    if (entry.def !== undefined) bug(`shape ${describe(id, entry.names)} is already defined`);
    entry.def = makeShape(id, entry, sortFields(fields), fields);
    entry.complete = undefined;
  }

  isDefined(id: ShapeId): boolean {
    return this.table.get(id).def !== undefined;
  }

  get(id: ShapeId): ShapeDef {
    const entry = this.table.get(id);
    const { complete } = entry;
    if (entry.def === undefined && complete !== undefined) {
      // A request for the fields from within `complete` finds the shape without them.
      entry.complete = undefined;
      complete();
    }
    return entry.def ?? bug(`shape ${describe(id, entry.names)} is reserved but not defined yet`);
  }

  /** Available for a reserved shape too. */
  names(id: ShapeId): readonly string[] {
    return this.table.get(id).names;
  }

  decl(id: ShapeId): ShapeDecl | undefined {
    return this.table.get(id).decl;
  }

  annotate(id: ShapeId, meta: ShapeMeta): void {
    const { names, origin } = this.table.get(id);
    if (meta.name !== undefined) addName(names, meta.name);
    if (meta.origin !== undefined) addOrigin(origin, meta.origin);
  }
}

export class EnumTable {
  private readonly table = new DefTable<EnumId, EnumDef & { readonly names: string[] }>();

  constructor(private readonly sym: SymOf) {}

  intern(variants: readonly LiteralValue[]): EnumId {
    assert(variants.length > 0, "an enum needs a variant");
    variants.forEach(assertLiteral);
    const sorted = sortLiterals(variants);
    assert(sorted.length !== 2 || !sorted.every((v) => typeof v === "boolean"), "the set of both booleans is the type bool");
    return this.table.intern(enumWords(sorted, this.sym), (id) => ({
      id,
      variants: [...new Set(variants)],
      names: [],
    }));
  }

  get(id: EnumId): EnumDef {
    return this.table.get(id);
  }

  addName(id: EnumId, name: string): void {
    addName(this.table.get(id).names, name);
  }
}

interface UnionEntry extends UnionDef {
  variants: readonly UnionVariant[];
  readonly names: string[];
  /** The source position whose order `variants` has. Infinite when no declaration gave it. */
  declaredAt: number;
}

export class UnionTable {
  private readonly table = new DefTable<UnionId, UnionEntry>();

  constructor(private readonly sym: SymOf) {}

  intern(discriminant: string, declared: readonly UnionVariant[], declaredAt: number): UnionId {
    // Two declarations of one structure are one member.
    const variants = declared.filter((v, i) => declared.findIndex((w) => w.tag === v.tag && w.shape === v.shape) === i);
    assert(variants.length > 1, "a union needs two variants: a single one is its object type");
    for (const { tag } of variants) assertLiteral(tag);
    const sorted = [...variants].sort((a, b) => compareLiterals(a.tag, b.tag));
    assertDistinct(sorted.map((v) => v.tag), `tag of a union over "${discriminant}"`);
    const ordered = variants.map(({ tag, shape }) => ({ tag, shape }));
    const id = this.table.intern(unionWords(discriminant, sorted, this.sym), (id) => ({
      id,
      discriminant,
      variants: ordered,
      names: [],
      declaredAt,
    }));
    const entry = this.table.get(id);
    if (declaredAt < entry.declaredAt) {
      entry.variants = ordered;
      entry.declaredAt = declaredAt;
    }
    return id;
  }

  get(id: UnionId): UnionDef {
    return this.table.get(id);
  }

  addName(id: UnionId, name: string): void {
    addName(this.table.get(id).names, name);
  }
}

export class NewtypeTable {
  private readonly table = new DefTable<NewtypeId, NewtypeDef>();

  constructor(private readonly sym: SymOf) {}

  intern(name: string, base: TyId, unit: NewtypeUnit | undefined): NewtypeId {
    return this.table.intern(newtypeWords(name, base, unit, this.sym), (id) =>
      unit === undefined ? { id, name, base } : { id, name, base, unit },
    );
  }

  get(id: NewtypeId): NewtypeDef {
    return this.table.get(id);
  }
}

function makeShape(
  id: ShapeId,
  entry: ShapeEntry,
  sorted: readonly FieldDef[],
  declared: readonly FieldDef[],
): ShapeDef {
  const { names, origin, decl } = entry;
  const def = { id, fields: sorted, declOrder: declared.map((f) => f.name), names, origin };
  return decl === undefined ? def : { ...def, decl };
}

function sortFields(fields: readonly FieldDef[]): readonly FieldDef[] {
  const sorted = [...fields].sort((a, b) => compareText(a.name, b.name));
  assertDistinct(sorted.map((f) => f.name), "field");
  return sorted;
}

function assertDistinct(sorted: readonly LiteralValue[], what: string): void {
  sorted.forEach((value, i) => assert(i === 0 || value !== sorted[i - 1], `duplicate ${what}: "${value}"`));
}

function assertLiteral(value: LiteralValue): void {
  assert(typeof value !== "number" || Number.isFinite(value), `${value} is not the value of a literal type`);
}

function addName(names: string[], name: string): void {
  if (!names.includes(name)) names.push(name);
}

function addOrigin(origin: Span[], span: Span): void {
  const known = origin.some((s) => s.file === span.file && s.start === span.start && s.end === span.end);
  if (!known) origin.push(span);
}

function describe(id: ShapeId, names: readonly string[]): string {
  return names[0] ?? `#${id}`;
}
