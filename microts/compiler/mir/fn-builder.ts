import { assert, bug, unreachable } from "../support/assert.ts";
import { idOf } from "../support/ids.ts";
import type { CapId, CellId, IndexVec, LabelId, MirLocalId, StaticId, TyId, UnitId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { TypeInterner } from "../types/interner.ts";
import { isNumeric } from "../types/ty.ts";
import { base, op, proj, rv } from "./construct.ts";
import type {
  Binding,
  CellAccessMode,
  MatchArm,
  MatchBind,
  MatchPattern,
  MirBlock,
  MirFn,
  MirStmt,
  Operand,
  Place,
  Projection,
  Rvalue,
  TrapReason,
} from "./nodes.ts";
import { makePlace, operandType, type PlaceEnv, type PlaceTables, project } from "./place.ts";

/** The program tables a body refers to. A `MirProgram` and a `MirBuilder` both qualify. */
export interface BodyTables extends PlaceTables {
  readonly units: IndexVec<UnitId, { readonly cap: CapId }>;
}

export interface LocalOptions {
  readonly mutable?: boolean;
  /** Default: "value". */
  readonly binding?: Binding;
  /** Default: the builder's current span. */
  readonly span?: Span;
}

export interface ForRangeSpec {
  readonly name: string;
  readonly from: Operand;
  readonly to: Operand;
  readonly reverse?: boolean;
}

export interface ForEachSpec {
  readonly item: string;
  /** What the loop does with the elements. Default: "value". */
  readonly binding?: Binding;
  readonly source: Operand;
  readonly index?: { readonly name: string; readonly ty: TyId };
}

/** A local that receives part of a matched value. Its type is that of the part. */
export interface BindSpec {
  readonly name: string;
  /** The field of a sum variant. Left out for the payload of `some` and of a union member. */
  readonly field?: string;
  /** Default: "value". */
  readonly binding?: Binding;
  readonly mutable?: boolean;
}

export interface ArmSpec {
  readonly pattern: MatchPattern;
  readonly binds?: readonly BindSpec[];
  /** Receives the bound locals in the order of `binds`. */
  readonly body: (...bound: MirLocalId[]) => void;
}

export interface MatchOptions {
  /** The arms cover every value of the scrutinee's type. Default: false. */
  readonly exhaustive?: boolean;
}

/** The patterns that have a payload. */
export type PayloadPattern = Extract<MatchPattern, { readonly kind: "variant" | "some" }>;

/** One local per bind, in order. */
export type BoundLocals<B extends readonly BindSpec[]> = { readonly [K in keyof B]: MirLocalId };

export interface SortBySpec {
  readonly target: Place;
  /** The names of the two elements. Default: "a" and "b". */
  readonly a?: string;
  readonly b?: string;
  readonly result: { readonly ty: TyId; readonly name?: string; readonly mutable?: boolean };
}

/**
 * Builds the body of one function. Statements go to the innermost open block; the
 * structured helpers open a block, run a callback that fills it and close it.
 *
 * A binding is "value" unless the caller says otherwise. A new label and a new local get the next id of the
 * function, so a pass can use a FnBuilder to extend a function that has a body.
 */
export class FnBuilder {
  /** The span of the statements and locals created next. */
  span: Span;
  private readonly env: PlaceEnv;
  private readonly open: MirBlock[] = [];

  constructor(
    readonly interner: TypeInterner,
    readonly tables: BodyTables,
    readonly fn: MirFn,
  ) {
    this.env = { interner, tables, locals: fn.locals };
    this.span = fn.origin.span;
  }

  // Blocks

  /** The statements `fill` pushes, as a block of their own. */
  collect(fill: () => void): MirBlock {
    const block: MirBlock = { stmts: [] };
    this.open.push(block);
    fill();
    const closed = this.open.pop();
    if (closed !== block) bug("FnBuilder: blocks were closed out of order");
    return block;
  }

  /** Builds and installs the body. */
  define(fill: () => void): void {
    assert(this.fn.role !== "extern", `the extern function "${this.fn.name}" has no body`);
    assert(this.fn.body === null, `the function "${this.fn.name}" has a body already`);
    this.fn.body = this.collect(fill);
  }

  push(...stmts: readonly MirStmt[]): void {
    const block = this.open.at(-1) ?? bug("FnBuilder: no open block");
    block.stmts.push(...stmts);
  }

  withSpan<T>(span: Span, run: () => T): T {
    const outer = this.span;
    this.span = span;
    const result = run();
    this.span = outer;
    return result;
  }

  // Locals and labels

  param(index: number): MirLocalId {
    return this.fn.params[index] ?? bug(`the function "${this.fn.name}" has no parameter ${index}`);
  }

  /** A local without a declaring statement; the caller declares it once. */
  newLocal(name: string, ty: TyId, options: LocalOptions = {}): MirLocalId {
    const { mutable = false, binding = "value", span = this.span } = options;
    return this.fn.locals.push({ name, ty, mutable, binding, span });
  }

  newLabel(): LabelId {
    return idOf<LabelId>(this.fn.labelCount++);
  }

  // Simple statements

  /** Declares a local; with a null value it is declared without one. */
  let(ty: TyId, value: Rvalue | null, name = "", options: LocalOptions = {}): MirLocalId {
    const local = this.newLocal(name, ty, options);
    this.push({ kind: "let", local, value, span: this.span });
    return local;
  }

  /**
   * Declares a reference local that names `place`. The reference a call returns is
   * received by `let` with the option `binding: "ref"`. In the phase "owned" the same with
   * a null value declares a local that an `assign` of `rv.ref(place)` binds on each path.
   */
  letRef(binding: Exclude<Binding, "value">, place: Place, name = "", options: Omit<LocalOptions, "binding"> = {}): MirLocalId {
    return this.let(place.ty, rv.ref(place, binding === "mut"), name, { ...options, binding });
  }

  assign(place: Place, value: Rvalue): void {
    this.push({ kind: "assign", place, value, span: this.span });
  }

  eval(value: Rvalue): void {
    this.push({ kind: "eval", value, span: this.span });
  }

  ret(value: Operand | null = null): void {
    this.push({ kind: "return", value, span: this.span });
  }

  /** The reason "throw" comes with a message, every other one without. */
  trap(reason: TrapReason, message: Operand | null = null): void {
    assert((reason === "throw") === (message !== null), `a trap with the reason "${reason}" ${message === null ? "needs a" : "has no"} message`);
    this.push({ kind: "trap", reason, message, span: this.span });
  }

  /**
   * Binds the payload of a place that matches `pattern`; the locals are in scope after
   * the statement. Phase "owned" only.
   */
  unwrap<const B extends readonly BindSpec[]>(
    place: Place,
    pattern: PayloadPattern,
    binds: B,
    trap: Exclude<TrapReason, "throw">,
  ): BoundLocals<B> {
    const bound = this.bindAll(place, pattern, binds);
    this.push({ kind: "unwrap", place, pattern, binds: bound, trap, span: this.span });
    // `bindAll` returns one entry per element of `binds`.
    return bound.map(({ local }) => local) as BoundLocals<B>;
  }

  break_(label: LabelId): void {
    this.push({ kind: "break", label, span: this.span });
  }

  continue_(label: LabelId): void {
    this.push({ kind: "continue", label, span: this.span });
  }

  // Structured statements. The span is the one current before the body runs.

  if_(cond: Operand, then: () => void, otherwise?: () => void): void {
    const { span } = this;
    const thenBlock = this.collect(then);
    const elseBlock = otherwise === undefined ? null : this.collect(otherwise);
    this.push({ kind: "if", cond, then: thenBlock, else: elseBlock, span });
  }

  match(scrutinee: Place, arms: readonly ArmSpec[], { exhaustive = false }: MatchOptions = {}): void {
    const { span } = this;
    const built = arms.map(({ pattern, binds = [], body }): MatchArm => {
      const bound = this.bindAll(scrutinee, pattern, binds);
      return { pattern, binds: bound, body: this.collect(() => body(...bound.map(({ local }) => local))) };
    });
    this.push({ kind: "match", scrutinee, arms: built, exhaustive, span });
  }

  private bindAll(place: Place, pattern: MatchPattern, binds: readonly BindSpec[]): MatchBind[] {
    return binds.map(({ name, field = null, ...options }) => {
      const part = this.project(place, payloadStep(pattern, field));
      return { field, local: this.newLocal(name, part.ty, options) };
    });
  }

  loop(body: (label: LabelId) => void): void {
    const { span } = this;
    const label = this.newLabel();
    this.push({ kind: "loop", label, body: this.collect(() => body(label)), span });
  }

  /** The loop variable has the type of `from`. */
  forRange({ name, from, to, reverse = false }: ForRangeSpec, body: (local: MirLocalId, label: LabelId) => void): void {
    const { span } = this;
    const label = this.newLabel();
    const local = this.newLocal(name, operandType(from));
    this.push({ kind: "forRange", label, local, from, to, reverse, body: this.collect(() => body(local, label)), span });
  }

  /** `index` is null in the callback exactly when the spec names none. */
  forEach(spec: ForEachSpec, body: (item: MirLocalId, index: MirLocalId | null, label: LabelId) => void): void {
    const { span } = this;
    const { source, binding = "value" } = spec;
    const elem = this.elementOf(operandType(source), "forEach");
    const label = this.newLabel();
    const item = this.newLocal(spec.item, elem, { binding });
    const index = spec.index === undefined ? null : this.newLocal(spec.index.name, spec.index.ty);
    this.push({ kind: "forEach", label, item, index, source, body: this.collect(() => body(item, index, label)), span });
  }

  /** The body compares the elements `a` and `b` and assigns the number `result`. */
  sortBy({ target, a = "a", b = "b", result }: SortBySpec, body: (a: MirLocalId, b: MirLocalId, result: MirLocalId) => void): void {
    const { span } = this;
    const elem = this.elementOf(target.ty, "sortBy");
    assert(isNumeric(this.interner.get(result.ty)), "sortBy: the result of a comparison is a number");
    const first = this.newLocal(a, elem, { binding: "ref" });
    const second = this.newLocal(b, elem, { binding: "ref" });
    const order = this.newLocal(result.name ?? "order", result.ty, { mutable: result.mutable ?? false });
    this.push({ kind: "sortBy", target, a: first, b: second, result: order, body: this.collect(() => body(first, second, order)), span });
  }

  private elementOf(ty: TyId, what: string): TyId {
    return this.interner.elementType(ty) ?? bug(`${what} over a value of kind "${this.interner.get(ty).kind}"`);
  }

  /** A block `break` can leave through the label the callback receives. */
  block(body: (label: LabelId) => void): void {
    const { span } = this;
    const label = this.newLabel();
    this.push({ kind: "block", label, body: this.collect(() => body(label)), span });
  }

  /** A block without a label: a scope for its locals. */
  scope(body: () => void): void {
    const { span } = this;
    this.push({ kind: "block", label: null, body: this.collect(body), span });
  }

  // Places

  local(local: MirLocalId, ...projections: readonly Projection[]): Place {
    return makePlace(this.env, base.local(local), projections);
  }

  /** The content of a cell, for phases before "reactive-lowered". */
  cell(cell: CellId, instance: Operand, access: CellAccessMode, ...projections: readonly Projection[]): Place {
    return makePlace(this.env, base.cell(cell, instance, access), projections);
  }

  /** The storage of one unit instance: the place a reference local of type `unitdata` names. */
  instance(unit: UnitId, instance: Operand): Place {
    return makePlace(this.env, base.cap(this.tables.units.get(unit).cap), [proj.unit(instance)]);
  }

  /** The storage of a cell behind its unit's capability, from "reactive-lowered" on. */
  stored(cell: CellId, instance: Operand, ...projections: readonly Projection[]): Place {
    return this.project(this.instance(this.tables.cells.get(cell).unit, instance), proj.cell(cell), ...projections);
  }

  static(id: StaticId, ...projections: readonly Projection[]): Place {
    return makePlace(this.env, base.static(id), projections);
  }

  /** A new place with the projections appended. */
  project(place: Place, ...projections: readonly Projection[]): Place {
    return project(this.env, place, ...projections);
  }

  /** The place that the first `length` projections of a place lead to. */
  within({ base, proj }: Place, length: number): Place {
    return makePlace(this.env, base, proj.slice(0, length));
  }

  /** `read` of a local, the most frequent operand. */
  read(local: MirLocalId, ...projections: readonly Projection[]): Operand {
    return op.read(this.local(local, ...projections));
  }

  // Constants whose type is a well-known id

  bool(value: boolean): Operand {
    return op.constant({ kind: "bool", value }, this.interner.bool);
  }

  i32(value: number): Operand {
    return op.int(value, this.interner.i32);
  }

  str(value: string): Operand {
    return op.constant({ kind: "str", value }, this.interner.str);
  }

  unit(): Operand {
    return op.constant({ kind: "unit" }, this.interner.unit);
  }

  /** The reference of a singleton unit. */
  singleton(unit: UnitId): Operand {
    return op.singleton(this.interner.unitref(unit));
  }
}

/** The projection to the part a bind receives. */
function payloadStep(pattern: MatchPattern, field: string | null): Projection {
  switch (pattern.kind) {
    case "variant":
      return field === null ? proj.variant(pattern.name) : proj.variantField(pattern.name, field);
    case "some":
      return field === null ? proj.some : bug(`the payload of "some" has no field "${field}"`);
    case "none":
    case "const":
    case "default":
      return bug(`the pattern "${pattern.kind}" has no payload to bind`);
    default:
      return unreachable(pattern, "pattern");
  }
}
