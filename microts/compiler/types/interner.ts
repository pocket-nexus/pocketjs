import { assert, bug, unreachable } from "../support/assert.ts";
import type { DefId, EnumId, NewtypeId, ShapeId, SumId, SymId, TyId, UnionId, UnitId } from "../support/ids.ts";
import { StringInterner } from "../support/intern.ts";
import {
  DefTable,
  type EnumDef,
  EnumTable,
  type FieldDef,
  type NewtypeDef,
  NewtypeTable,
  type NewtypeUnit,
  type ShapeDef,
  type ShapeMeta,
  ShapeTable,
  type UnionDef,
  UnionTable,
  type UnionVariant,
} from "./defs.ts";
import { assertCount, isSameDeclaration, type LiteralValue, normaliseLiteral, type ShapeDecl, tyWords } from "./keys.ts";
import { Substitution } from "./substitute.ts";
import type { Absence, CellAccess, CellFlavor, FloatBits, IntBits, Ty } from "./ty.ts";

/**
 * Owns every type of a session. Structurally equal types get one id, so type equality
 * is `===` on TyId. Each constructor normalises before it interns, and `intern` goes
 * through the constructors: no un-normalised type exists.
 */
export class TypeInterner {
  private readonly strings = new StringInterner();
  private readonly sym = (text: string): SymId => this.strings.intern(text);
  private readonly types = new DefTable<TyId, Ty>();
  private readonly shapes = new ShapeTable(this.sym);
  private readonly enums = new EnumTable(this.sym);
  private readonly unions = new UnionTable(this.sym);
  private readonly newtypes = new NewtypeTable(this.sym);
  private readonly paramMemo = new Map<TyId, boolean>();

  readonly error = this.cons({ kind: "error" });
  readonly never = this.cons({ kind: "never" });
  readonly unit = this.cons({ kind: "unit" });
  readonly null = this.cons({ kind: "null" });
  readonly bool = this.cons({ kind: "bool" });
  readonly i8 = this.int(8, true);
  readonly i16 = this.int(16, true);
  readonly i32 = this.int(32, true);
  readonly i64 = this.int(64, true);
  readonly u8 = this.int(8, false);
  readonly u16 = this.int(16, false);
  readonly u32 = this.int(32, false);
  readonly u64 = this.int(64, false);
  readonly usize = this.cons({ kind: "usize" });
  readonly f32 = this.float(32);
  readonly f64 = this.float(64);
  readonly str = this.cons({ kind: "str" });
  readonly view = this.cons({ kind: "view" });
  readonly noderef = this.cons({ kind: "noderef" });

  // Types

  get(id: TyId): Ty {
    return this.types.get(id);
  }

  intern(ty: Ty): TyId {
    switch (ty.kind) {
      case "error":
      case "never":
      case "unit":
      case "null":
      case "bool":
      case "usize":
      case "str":
      case "view":
      case "noderef":
        return this.cons({ kind: ty.kind });
      case "int":
        return this.int(ty.bits, ty.signed);
      case "float":
        return this.float(ty.bits);
      case "enum":
        return this.enumOf(ty.def);
      case "newtype":
        return this.newtypeOf(ty.def);
      case "array":
        return this.array(ty.elem);
      case "fixed":
        return this.fixed(ty.elem, ty.len);
      case "tuple":
        return this.tuple(ty.elems);
      case "option":
        return this.option(ty.inner, ty.absent);
      case "object":
        return this.object(ty.shape);
      case "union":
        return this.unionOf(ty.def);
      case "cap":
        return this.cap(ty.inner, ty.capacity);
      case "fn":
        return this.fn(ty.params, ty.ret, ty.async);
      case "cell":
        return this.cell(ty.inner, ty.access, ty.flavor);
      case "task":
        return this.task(ty.result);
      case "param":
        return this.param(ty.def);
      case "sum":
        return this.sum(ty.def);
      case "unitref":
        return this.unitref(ty.unit);
      case "instance":
        return this.instance();
      case "unitdata":
        return this.unitdata(ty.unit);
      default:
        return unreachable(ty, "type");
    }
  }

  int(bits: IntBits, signed: boolean): TyId {
    return this.cons({ kind: "int", bits, signed });
  }

  float(bits: FloatBits): TyId {
    return this.cons({ kind: "float", bits });
  }

  array(elem: TyId): TyId {
    return this.cons({ kind: "array", elem });
  }

  /** `[]` has no element type: a fixed array of length 0 is the empty tuple. */
  fixed(elem: TyId, len: number): TyId {
    assertCount(len, "the length of a fixed array");
    if (len === 0) return this.tuple([]);
    return this.cons({ kind: "fixed", elem, len });
  }

  /**
   * `[T, T]` is a fixed array however it was written, so that `[A, B]` with both
   * parameters replaced by one type equals it.
   */
  tuple(elems: readonly TyId[]): TyId {
    const [first] = elems;
    if (first !== undefined && elems.every((e) => e === first)) return this.fixed(first, elems.length);
    return this.cons({ kind: "tuple", elems: [...elems] });
  }

  /**
   * `inner | undefined`, or `inner | null`: the type with one more value. A type that has the
   * value already stays as it is. `undefined` is the outer absent value of a type with both,
   * whichever was added first.
   */
  option(inner: TyId, absent: Absence = "undefined"): TyId {
    const ty = this.get(inner);
    const nothing = absent === "null" ? this.null : this.unit;
    if (ty.kind === "error") return inner;
    if (ty.kind === "never" || inner === nothing) return nothing;
    if (inner === this.unit) return this.cons({ kind: "option", inner: this.null, absent: "undefined" });
    if (ty.kind === "option") {
      if (ty.absent === absent) return inner;
      if (absent === "null") return this.cons({ kind: "option", inner: this.option(ty.inner, absent), absent: "undefined" });
    }
    return this.cons({ kind: "option", inner, absent });
  }

  /** In a generic function `inner` may be a parameter; substitution checks its argument. */
  cap(inner: TyId, capacity: number): TyId {
    assertCount(capacity, "a capacity");
    const { kind } = this.get(inner);
    if (kind === "error") return inner;
    const fits = kind === "str" || kind === "array" || kind === "param";
    assert(fits, `a capacity applies to a string or an array, not to "${kind}"`);
    return this.cons({ kind: "cap", inner, capacity });
  }

  fn(params: readonly TyId[], ret: TyId, async = false): TyId {
    return this.cons({ kind: "fn", params: [...params], ret, async });
  }

  cell(inner: TyId, access: CellAccess, flavor: CellFlavor): TyId {
    return this.cons({ kind: "cell", inner, access, flavor });
  }

  task(result: TyId): TyId {
    return this.cons({ kind: "task", result });
  }

  param(def: DefId): TyId {
    return this.cons({ kind: "param", def });
  }

  /** The id is the whole identity: two sums with equal variants are different types. */
  sum(def: SumId): TyId {
    return this.cons({ kind: "sum", def });
  }

  unitref(unit: UnitId): TyId {
    return this.cons({ kind: "unitref", unit });
  }

  instance(): TyId {
    return this.cons({ kind: "instance" });
  }

  unitdata(unit: UnitId): TyId {
    return this.cons({ kind: "unitdata", unit });
  }

  /** Accepts a reserved shape that is not defined yet. */
  object(shape: ShapeId): TyId {
    return this.cons({ kind: "object", shape });
  }

  enumOf(def: EnumId): TyId {
    return this.cons({ kind: "enum", def });
  }

  unionOf(def: UnionId): TyId {
    return this.cons({ kind: "union", def });
  }

  newtypeOf(def: NewtypeId): TyId {
    return this.cons({ kind: "newtype", def });
  }

  // Definitions

  /** `fields` are given in declaration order; the order is not part of the identity. */
  internShape(fields: readonly FieldDef[], meta: ShapeMeta = {}): ShapeId {
    return this.shapes.intern(fields.map((f) => this.normaliseField(f)), meta);
  }

  /**
   * The id of a nominal declaration with its type arguments. The same declaration and
   * arguments give the same id, which may be defined already: `substitute` makes
   * instances too. Whether a declaration is nominal must not depend on the type that
   * lowering started from, or one type gets a nominal and a structural shape.
   *
   * `complete` defines the shape. It runs when the fields are asked for before
   * `defineShape` was called, and never after that.
   */
  reserveShape(decl: ShapeDecl, complete?: () => void): ShapeId {
    return this.shapes.reserve(decl, complete);
  }

  defineShape(id: ShapeId, fields: readonly FieldDef[]): void {
    const params = this.paramsOf(this.object(id));
    for (const { name, ty } of fields) {
      // Two instances would share one identity otherwise.
      const inArgs = !this.containsParam(ty) || [...this.paramsOf(ty)].every((param) => params.has(param));
      assert(inArgs, `the field ${name} of the nominal shape ${this.shapeNames(id)[0]} uses a type parameter that is not among its arguments`);
    }
    this.shapes.define(id, fields.map((f) => this.normaliseField(f)));
  }

  isShapeDefined(id: ShapeId): boolean {
    return this.shapes.isDefined(id);
  }

  addShapeName(id: ShapeId, name: string): void {
    this.shapes.annotate(id, { name });
  }

  /** `variants` are given in declaration order; the order is not part of the identity. */
  internEnum(variants: readonly LiteralValue[], name?: string): EnumId {
    const id = this.enums.intern(variants.map(normaliseLiteral));
    if (name !== undefined) this.enums.addName(id, name);
    return id;
  }

  addEnumName(id: EnumId, name: string): void {
    this.enums.addName(id, name);
  }

  /**
   * `members` are given in declaration order; the order is not part of the identity.
   * `declaredAt` is the position of the declaration in an order of the whole program: the
   * union has the variant order of its earliest declaration, whichever is interned first.
   * Without a position the order counts only until a declaration with one is interned.
   * A position must therefore not be given once something refers to variants by index.
   */
  internUnion(discriminant: string, members: readonly UnionVariant[], name?: string, declaredAt = Infinity): UnionId {
    const variants = members.map(({ tag, shape }) => ({ tag: normaliseLiteral(tag), shape }));
    for (const { tag, shape } of variants) {
      // A reserved member has no fields to check yet.
      if (!this.shapes.isDefined(shape) || this.isTagged(shape, discriminant, tag)) continue;
      bug(`the member "${tag}" of a union has no field "${discriminant}" with that literal`);
    }
    const id = this.unions.intern(discriminant, variants, declaredAt);
    if (name !== undefined) this.unions.addName(id, name);
    return id;
  }

  addUnionName(id: UnionId, name: string): void {
    this.unions.addName(id, name);
  }

  /** The unit takes part in the identity: a user newtype may share a name with a unit type. */
  internNewtype(name: string, base: TyId, unit?: NewtypeUnit): NewtypeId {
    return this.newtypes.intern(name, base, unit);
  }

  /** Throws CompilerBug for a shape that is reserved and has no way to be completed. */
  shape(id: ShapeId): ShapeDef {
    return this.shapes.get(id);
  }

  /** Available for a reserved shape too. */
  shapeNames(id: ShapeId): readonly string[] {
    return this.shapes.names(id);
  }

  /** The declaration of a nominal shape. Available for a reserved shape too. */
  shapeDecl(id: ShapeId): ShapeDecl | undefined {
    return this.shapes.decl(id);
  }

  /** Whether the values are the instances of a class. Available for a reserved shape too. */
  isClass(id: ShapeId): boolean {
    const decl = this.shapes.decl(id);
    return decl !== undefined && decl.kind !== "type";
  }

  /** The name the canonical text of a value starts with: that of its class, null for a record and an instance of an anonymous class. */
  className(id: ShapeId): string | null {
    const decl = this.shapes.decl(id);
    return decl?.kind === "class" ? decl.name : null;
  }

  /** Whether both are shapes of one nominal declaration, with equal or different arguments. */
  isSameDeclaration(a: ShapeId, b: ShapeId): boolean {
    const [one, other] = [this.shapes.decl(a), this.shapes.decl(b)];
    return one !== undefined && other !== undefined && isSameDeclaration(one, other);
  }

  /** Whether the field is a private name of a class, which is no property. */
  isPrivate(shape: ShapeId, field: string): boolean {
    return field.startsWith("#") && this.isClass(shape);
  }

  /** The fields that are properties of the value. */
  properties(id: ShapeId): readonly FieldDef[] {
    return this.isClass(id) ? this.shape(id).fields.filter((field) => !field.name.startsWith("#")) : this.shape(id).fields;
  }

  enumDef(id: EnumId): EnumDef {
    return this.enums.get(id);
  }

  unionDef(id: UnionId): UnionDef {
    return this.unions.get(id);
  }

  newtype(id: NewtypeId): NewtypeDef {
    return this.newtypes.get(id);
  }

  // Queries

  fieldOf(shape: ShapeId, name: string): FieldDef | undefined {
    return this.shape(shape).fields.find((f) => f.name === name);
  }

  /** The type of the value a field holds: `option(ty)` for an optional field. */
  valueType(field: FieldDef): TyId {
    return field.optional ? this.option(field.ty) : field.ty;
  }

  /** The value type of a field of an object type; undefined for any other type or field. */
  fieldType(id: TyId, name: string): TyId | undefined {
    const ty = this.get(id);
    if (ty.kind !== "object") return undefined;
    const field = this.fieldOf(ty.shape, name);
    return field && this.valueType(field);
  }

  /** The element type of an array, a fixed array or an array with a capacity. */
  elementType(id: TyId): TyId | undefined {
    const ty = this.get(id);
    switch (ty.kind) {
      case "array":
      case "fixed":
        return ty.elem;
      case "cap":
        return this.elementType(ty.inner);
      default:
        return undefined;
    }
  }

  /**
   * The types a type is built from. Object fields appear with their value type. A sum has
   * none here: the interner does not know its variants.
   */
  children(id: TyId): readonly TyId[] {
    const ty = this.get(id);
    switch (ty.kind) {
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
      case "param":
      case "sum":
      case "unitref":
      case "instance":
      case "unitdata":
        return [];
      case "newtype":
        return [this.newtype(ty.def).base];
      case "array":
      case "fixed":
        return [ty.elem];
      case "tuple":
        return ty.elems;
      case "option":
      case "cap":
      case "cell":
        return [ty.inner];
      case "object":
        return this.shape(ty.shape).fields.map((f) => this.valueType(f));
      case "union":
        return this.unionDef(ty.def).variants.map((v) => this.object(v.shape));
      case "fn":
        return [...ty.params, ty.ret];
      case "task":
        return [ty.result];
      default:
        return unreachable(ty, "type");
    }
  }

  /** The type and everything it is built from, each once, a type before its parts. */
  reachable(root: TyId): Generator<TyId, void, undefined> {
    return this.closure(root, (id) => this.children(id));
  }

  walk(root: TyId, visit: (id: TyId, ty: Ty) => void): void {
    for (const id of this.reachable(root)) visit(id, this.get(id));
  }

  /**
   * Every type parameter a type depends on: those it is built from. For a nominal shape
   * these are the ones in its arguments, which are part of its identity even when no field
   * uses them; the fields depend on no other parameter, and they need not be known.
   */
  paramsOf(id: TyId): ReadonlySet<DefId> {
    const params = new Set<DefId>();
    for (const part of this.closure(id, (next) => this.declArgs(next) ?? this.children(next))) {
      const ty = this.get(part);
      if (ty.kind === "param") params.add(ty.def);
    }
    return params;
  }

  containsParam(id: TyId): boolean {
    // Neither the arguments of a nominal shape nor the fields of a structural one change,
    // so a stored answer stays valid.
    let known = this.paramMemo.get(id);
    if (known === undefined) {
      known = this.paramsOf(id).size > 0;
      this.paramMemo.set(id, known);
    }
    return known;
  }

  /**
   * Replaces type parameters, all at once. Parameters without an entry stay. A shape
   * that changes is interned without the names of the generic one: `Box` would name
   * every instance alike.
   */
  substitute(id: TyId, mapping: ReadonlyMap<DefId, TyId>): TyId {
    if (mapping.size === 0 || !this.containsParam(id)) return id;
    return new Substitution(this, mapping).ty(id);
  }

  /** The types reached from `root` over `next`, each once, in preorder. */
  private *closure(root: TyId, next: (id: TyId) => readonly TyId[]): Generator<TyId, void, undefined> {
    const seen = new Set<TyId>();
    const pending = [root];
    for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
      if (seen.has(id)) continue;
      seen.add(id);
      yield id;
      pending.push(...[...next(id)].reverse());
    }
  }

  private declArgs(id: TyId): readonly TyId[] | undefined {
    const ty = this.get(id);
    return ty.kind === "object" ? this.shapeDecl(ty.shape)?.args : undefined;
  }

  private isTagged(shape: ShapeId, discriminant: string, tag: LiteralValue): boolean {
    const field = this.fieldOf(shape, discriminant);
    if (field === undefined || field.optional) return false;
    const ty = this.get(field.ty);
    return ty.kind === "enum" && this.enumDef(ty.def).variants.includes(tag);
  }

  private normaliseField({ name, ty, optional, readonly }: FieldDef): FieldDef {
    const def = this.get(ty);
    return { name, ty: optional && def.kind === "option" && def.absent === "undefined" ? def.inner : ty, optional, readonly };
  }

  private cons(ty: Ty): TyId {
    return this.types.intern(tyWords(ty, this.sym), () => ty);
  }
}
