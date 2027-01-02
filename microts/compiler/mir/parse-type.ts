// Types and the declarations of nominal types. A type is interned as it is read, so a
// reference to a declaration reads that declaration first, wherever it is in the text.

import { unreachable } from "../support/assert.ts";
import { type AnyId, IdMap, IndexVec, type ShapeId, type SumId, type TyId, type UnionId } from "../support/ids.ts";
import type { FieldDef, UnionVariant } from "../types/defs.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { LiteralValue, ShapeDeclKind } from "../types/keys.ts";
import type { Token } from "./lex.ts";
import type { EnumLayout, NewtypeLayout, NominalTypes, StructField, SumDef, SumField, SumVariant, UnionLayout } from "./nodes.ts";
import { type Cursor, ParseFailure } from "./parse-cursor.ts";
import type { DeclIndex, DeclSite, DeclTable, EnumPos, NewtypePos, RefParser, StructPos, UnionPos } from "./parse-index.ts";
import { NEWTYPE_UNITS, SUM_ORIGINS } from "./parse-words.ts";
import { type NominalKind, quote } from "./print-names.ts";

/** Types whose name is the name of their field in the TypeInterner. */
const BUILTIN_TYPES = [
  "error", "never", "unit", "null", "bool", "i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64", "usize", "f32", "f64", "str", "view", "noderef",
] as const;
const NOMINAL_KINDS = ["struct", "enum", "union", "newtype", "sum"] as const satisfies readonly NominalKind[];

type Progress<T> = { readonly kind: "active" } | { readonly kind: "failed" } | { readonly kind: "done"; readonly value: T };

/** Results of declarations that are read on demand, each once. */
class OnDemand<I extends AnyId, T> {
  private readonly progress = new Map<I, Progress<T>>();

  /** `cycle` fails: the declaration is needed while it is being read. */
  get(id: I, cycle: () => never, read: () => T): T {
    const known = this.progress.get(id);
    if (known?.kind === "done") return known.value;
    if (known?.kind === "active") return cycle();
    // The failure went to the first user of the declaration, which reported it.
    if (known?.kind === "failed") throw new ParseFailure(null, 0, 0);
    this.progress.set(id, { kind: "active" });
    try {
      const value = read();
      this.progress.set(id, { kind: "done", value });
      return value;
    } catch (e) {
      this.progress.set(id, { kind: "failed" });
      throw e;
    }
  }
}

interface ParsedStruct {
  readonly shape: ShapeId;
  readonly fields: readonly StructField[];
}

interface ParsedUnion {
  readonly def: UnionId;
  readonly variants: readonly UnionVariant[];
  readonly layout: UnionLayout;
}

export class TypeParser {
  readonly nominal: NominalTypes = { structs: new IdMap(), enums: new IdMap(), unions: new IdMap(), newtypes: new IdMap(), sums: new IndexVec() };
  private readonly index: DeclIndex;
  private readonly structs = new OnDemand<StructPos, ParsedStruct>();
  private readonly enums = new OnDemand<EnumPos, EnumLayout>();
  private readonly unions = new OnDemand<UnionPos, ParsedUnion>();
  private readonly newtypes = new OnDemand<NewtypePos, NewtypeLayout>();

  constructor(
    private readonly cursor: Cursor,
    private readonly refs: RefParser,
    private readonly types: TypeInterner,
  ) {
    this.index = refs.index;
  }

  // Types

  type(): TyId {
    return this.cursor.nested(() => {
      let ty = this.atom();
      while (this.cursor.takePunct("?")) ty = this.types.option(ty, this.cursor.takeWord("null") ? "null" : "undefined");
      return ty;
    });
  }

  private atom(): TyId {
    const { cursor, types } = this;
    const at = cursor.peek();
    if (cursor.takePunct("[")) {
      const elem = this.type();
      const len = cursor.takePunct(";") ? cursor.count("the length of a fixed array") : null;
      cursor.punct("]");
      return len === null ? types.array(elem) : types.fixed(elem, len);
    }
    if (cursor.takePunct("(")) return types.tuple(cursor.list(")", () => this.type()));
    if (at.kind === "string") return this.shortName(at.value);
    if (at.kind !== "identifier") return cursor.expected("a type");
    const builtin = BUILTIN_TYPES.find((name) => name === at.text);
    if (builtin !== undefined) return cursor.next(), types[builtin];
    const nominal = NOMINAL_KINDS.find((kind) => kind === at.text);
    if (nominal !== undefined) return cursor.next(), this.nominalRef(nominal);
    switch (at.text) {
      case "cap": {
        cursor.next();
        cursor.punct("<");
        const innerAt = cursor.peek();
        const inner = this.type();
        const { kind } = types.get(inner);
        if (kind !== "str" && kind !== "array" && kind !== "error") cursor.fail(`a capacity applies to str or an array, not to "${kind}"`, innerAt);
        cursor.punct(",");
        const capacity = cursor.count("a capacity");
        cursor.punct(">");
        return types.cap(inner, capacity);
      }
      case "task": {
        cursor.next();
        cursor.punct("<");
        const result = this.type();
        cursor.punct(">");
        return types.task(result);
      }
      case "unitref": {
        cursor.next();
        cursor.punct("<");
        const unit = this.refs.ref(this.index.units);
        cursor.punct(">");
        return types.unitref(unit);
      }
      case "unitdata": {
        cursor.next();
        cursor.punct("<");
        const unit = this.refs.ref(this.index.units);
        cursor.punct(">");
        return types.unitdata(unit);
      }
      case "instance":
        return cursor.next(), types.instance();
      default:
        return this.shortName(at.text);
    }
  }

  /** A name without its kind: one nominal type of any kind has it. */
  private shortName(name: string): TyId {
    const { index, cursor } = this;
    const kinds = NOMINAL_KINDS.filter((kind) => tableOf(index, kind).named(name).length > 0);
    const [kind, second] = kinds;
    if (kind === undefined) return cursor.fail(`unknown type "${name}"`);
    if (second !== undefined) return cursor.fail(`"${name}" names a ${kind} and a ${second}: write "${kind} ${name}"`);
    return this.nominalRef(kind);
  }

  private nominalRef(kind: NominalKind): TyId {
    const { types, index, refs } = this;
    const at = this.cursor.peek();
    switch (kind) {
      case "struct":
        return types.object(this.shape(refs.ref(index.structs), at));
      case "enum":
        return types.enumOf(this.enum(refs.ref(index.enums), at).def);
      case "union":
        return types.unionOf(this.union(refs.ref(index.unions), at).def);
      case "newtype":
        return types.newtypeOf(this.newtype(refs.ref(index.newtypes), at).def);
      case "sum":
        return types.sum(refs.ref(index.sums));
      default:
        return unreachable(kind, "kind of nominal type");
    }
  }

  // Declarations

  /** Fills the tables in text order. `recover` reports a failure and goes on. */
  declarations(recover: (run: () => void) => void): void {
    const { index, nominal, types } = this;
    const each = <I extends AnyId>(table: DeclTable<I>, add: (id: I, site: DeclSite) => void) => {
      for (const [id, site] of table.sites.entries()) recover(() => add(id, site));
    };
    each(index.structs, (id, { name, head }) => {
      const { shape, fields } = this.struct(id, head);
      const same = nominal.structs.tryGet(shape);
      if (same !== undefined) this.cursor.fail(`the struct has the fields of "${same.name}": two structs of one structure are one type`, head);
      nominal.structs.set(shape, { shape, name, fields });
    });
    each(index.enums, (id, { head }) => {
      const layout = this.enum(id, head);
      const same = nominal.enums.tryGet(layout.def);
      if (same !== undefined) this.cursor.fail(`the enum has the values of "${same.name}": two enums with the same values are one type`, head);
      nominal.enums.set(layout.def, layout);
    });
    each(index.unions, (id, { head }) => {
      const { def, variants, layout } = this.union(id, head);
      const same = nominal.unions.tryGet(def);
      if (same !== undefined) this.cursor.fail(`the union has the members of "${same.name}": two unions with the same members are one type`, head);
      // A recursive member had no fields yet when the union was interned.
      for (const { tag, shape } of variants) this.checkMember(shape, types.unionDef(def).discriminant, tag, head);
      nominal.unions.set(def, layout);
    });
    each(index.newtypes, (id, { head }) => {
      const layout = this.newtype(id, head);
      const same = nominal.newtypes.tryGet(layout.def);
      if (same !== undefined) this.cursor.fail(`the newtype has the source name and base of "${same.name}"`, head);
      nominal.newtypes.set(layout.def, layout);
    });
    each(index.sums, (id, site) => void nominal.sums.push(this.sum(id, site)));
  }

  /** The id of a struct. A nominal one has it before its fields are read. */
  private shape(id: StructPos, at: Token): ShapeId {
    const site = this.index.structs.sites.get(id);
    return site.nominal === null ? this.struct(id, at).shape : this.reserve(site, site.nominal);
  }

  /** The declaration is the identity, so a second call gives the same id. */
  private reserve({ name, head, rest }: DeclSite, kind: ShapeDeclKind): ShapeId {
    return this.cursor.at(rest, () => this.types.reserveShape({ kind, name: this.sourceName(name), span: this.cursor.spanOf(head), args: [] }));
  }

  /** The name in the source, which a declaration gives when it is not the name of the layout. */
  private sourceName(name: string): string {
    return this.cursor.takeWord("of") ? this.cursor.string("the source name, a string") : name;
  }

  private struct(id: StructPos, at: Token): ParsedStruct {
    const site = this.index.structs.sites.get(id);
    const cycle = () => this.cursor.fail(`the struct "${site.name}" contains itself: declare it "recursive"`, at);
    return this.structs.get(id, cycle, () =>
      this.cursor.at(site.rest, () => {
        const { nominal } = site;
        if (nominal !== null) this.sourceName(site.name);
        this.cursor.punct("{");
        const defs: FieldDef[] = [];
        const fields = this.cursor.list("}", () => this.field(defs));
        this.cursor.endOfLine();
        if (nominal === null) return { shape: this.types.internShape(defs, { name: site.name }), fields };
        const shape = this.reserve(site, nominal);
        this.types.defineShape(shape, defs);
        return { shape, fields };
      }),
    );
  }

  private field(defs: FieldDef[]): StructField {
    const { cursor } = this;
    const boxed = this.flag("boxed");
    const readonly = this.flag("readonly");
    const optional = this.flag("optional");
    const at = cursor.peek();
    const name = cursor.name("the name of a field");
    if (defs.some((def) => def.name === name)) cursor.fail(`the field "${name}" is declared twice`, at);
    cursor.punct(":");
    const ty = this.type();
    // The interner takes the option off the declared type of an optional field.
    defs.push({ name, ty, optional, readonly });
    return { name, ty: optional ? this.types.option(ty) : ty, boxed };
  }

  /** A field can have the name of a flag: its name is the word before the ":". */
  private flag(word: string): boolean {
    return !this.cursor.isPunct(":", 1) && this.cursor.takeWord(word);
  }

  private enum(id: EnumPos, at: Token): EnumLayout {
    const { cursor } = this;
    const { name, rest, head } = this.index.enums.sites.get(id);
    const cycle = () => cursor.fail(`the enum "${name}" contains itself`, at);
    return this.enums.get(id, cycle, () =>
      cursor.at(rest, () => {
        cursor.punct("{");
        const values: LiteralValue[] = [];
        const variantNames = cursor.list("}", () => {
          const variant = cursor.name("the name of a variant");
          cursor.punct("=");
          const valueAt = cursor.peek();
          const value = this.literal("the value of the variant");
          // Includes 0 and -0, which are one value.
          if (values.some((other) => other === value)) cursor.fail("the enum has this value already", valueAt);
          values.push(value);
          return variant;
        });
        cursor.endOfLine();
        if (values.length === 0) cursor.fail("an enum has at least one variant", head);
        if (values.length === 2 && values.every((value) => typeof value === "boolean")) cursor.fail("the enum of both booleans is the type bool", head);
        return { def: this.types.internEnum(values, name), name, variantNames };
      }),
    );
  }

  private union(id: UnionPos, at: Token): ParsedUnion {
    const { cursor, types } = this;
    const { name, rest, head } = this.index.unions.sites.get(id);
    const cycle = () => cursor.fail(`the union "${name}" contains itself: declare one of its structs "recursive"`, at);
    return this.unions.get(id, cycle, () =>
      cursor.at(rest, () => {
        cursor.word("by");
        const discriminant = cursor.name("the discriminant of the union");
        cursor.punct("{");
        const variants: UnionVariant[] = [];
        const variantNames = cursor.list("}", () => {
          const variant = cursor.name("the name of a variant");
          cursor.punct("=");
          const tagAt = cursor.peek();
          const tag = this.literal("the tag of the member");
          if (variants.some((other) => other.tag === tag)) cursor.fail("the union has this tag already", tagAt);
          cursor.punct(":");
          const memberAt = cursor.peek();
          const member = types.get(this.type());
          if (member.kind !== "object") return cursor.fail(`a member of a union is a struct, not "${member.kind}"`, memberAt);
          this.checkMember(member.shape, discriminant, tag, memberAt);
          variants.push({ tag, shape: member.shape });
          return variant;
        });
        cursor.endOfLine();
        if (variants.length < 2) cursor.fail("a union has at least two members", head);
        const def = types.internUnion(discriminant, variants, name);
        return { def, variants, layout: { def, name, variantNames } };
      }),
    );
  }

  /** The `Literal` production: the value of an enum variant or the tag of a union member. */
  private literal(what: string): LiteralValue {
    const { cursor } = this;
    const at = cursor.peek();
    if (at.kind === "string") return cursor.next(), at.value;
    if (cursor.isWord("true") || cursor.isWord("false")) return cursor.bool(what);
    const value = cursor.number(`${what}: a string, a number or a truth value`);
    return Number.isFinite(value) ? value : cursor.fail(`${what} is a finite number`, at);
  }

  /** A member has its tag as the type of the discriminant field. Nothing to check before its fields are read. */
  private checkMember(shape: ShapeId, discriminant: string, tag: LiteralValue, at: Token): void {
    const { types } = this;
    if (!types.isShapeDefined(shape)) return;
    const field = types.fieldOf(shape, discriminant);
    const ty = field === undefined || field.optional ? undefined : types.get(field.ty);
    if (ty?.kind === "enum" && types.enumDef(ty.def).variants.includes(tag)) return;
    this.cursor.fail(`the member with the tag ${typeof tag === "string" ? quote(tag) : tag} has no field "${discriminant}" of an enum with that value`, at);
  }

  private newtype(id: NewtypePos, at: Token): NewtypeLayout {
    const { cursor, types } = this;
    const { name, rest } = this.index.newtypes.sites.get(id);
    const cycle = () => cursor.fail(`the newtype "${name}" contains itself`, at);
    return this.newtypes.get(id, cycle, () =>
      cursor.at(rest, () => {
        const source = this.sourceName(name);
        cursor.punct("=");
        const base = this.type();
        const unit = cursor.takeWord("unit") ? cursor.choice(NEWTYPE_UNITS, "a unit") : undefined;
        cursor.endOfLine();
        return { def: types.internNewtype(source, base, unit), name };
      }),
    );
  }

  private sum(id: SumId, { name, rest }: DeclSite): SumDef {
    const { cursor } = this;
    return cursor.at(rest, () => {
      const origin = cursor.choice(SUM_ORIGINS, "the origin of a sum");
      cursor.punct("{");
      const variants = cursor.list("}", (): SumVariant => {
        const variant = cursor.name("the name of a variant");
        return { name: variant, fields: cursor.takePunct("{") ? cursor.list("}", () => this.sumField()) : [] };
      });
      cursor.endOfLine();
      return { id, name, origin, variants };
    });
  }

  private sumField(): SumField {
    const boxed = this.flag("boxed");
    const name = this.cursor.name("the name of a field");
    this.cursor.punct(":");
    return { name, ty: this.type(), boxed };
  }
}

function tableOf(index: DeclIndex, kind: NominalKind): { named(name: string): readonly AnyId[] } {
  switch (kind) {
    case "struct":
      return index.structs;
    case "enum":
      return index.enums;
    case "union":
      return index.unions;
    case "newtype":
      return index.newtypes;
    case "sum":
      return index.sums;
    default:
      return unreachable(kind, "kind of nominal type");
  }
}
