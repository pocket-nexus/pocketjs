import { assert, bug } from "../support/assert.ts";
import { idOf } from "../support/ids.ts";
import type { CapId, CellId, IndexVec, LabelId, MirLocalId, StaticId, TyId, UnitId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { TypeInterner } from "../types/interner.ts";
import { base, op, proj } from "./construct.ts";
import type { MatchArm, MatchPattern, MirBlock, MirFn, MirStmt, Operand, Place, Projection, Rvalue, TrapReason } from "./nodes.ts";
import { makePlace, operandType, type PlaceEnv, type PlaceTables, project } from "./place.ts";

/** The program tables a body refers to. A `MirProgram` and a `MirBuilder` both qualify. */
export interface BodyTables extends PlaceTables {
  readonly units: IndexVec<UnitId, { readonly cap: CapId }>;
}

export interface LocalOptions {
  readonly mutable?: boolean;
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
  readonly source: Place;
  readonly index?: { readonly name: string; readonly ty: TyId };
}

export interface ArmSpec {
  readonly pattern: MatchPattern;
  readonly body: () => void;
}

/**
 * Builds the body of one function. Statements go to the innermost open block; the
 * structured helpers open a block, run a callback that fills it and close it.
 *
 * Every binding starts as "value". A new label and a new local get the next id of the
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
    return this.fn.locals.push({ name, ty, mutable: options.mutable ?? false, binding: "value", span: options.span ?? this.span });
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

  assign(place: Place, value: Rvalue): void {
    this.push({ kind: "assign", place, value, span: this.span });
  }

  eval(value: Rvalue): void {
    this.push({ kind: "eval", value, span: this.span });
  }

  ret(value: Operand | null = null): void {
    this.push({ kind: "return", value, span: this.span });
  }

  trap(reason: TrapReason): void {
    this.push({ kind: "trap", reason, span: this.span });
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

  match(scrutinee: Place, arms: readonly ArmSpec[]): void {
    const { span } = this;
    const built = arms.map(({ pattern, body }): MatchArm => ({ pattern, body: this.collect(body) }));
    this.push({ kind: "match", scrutinee, arms: built, span });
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
    const { source } = spec;
    const elem = this.interner.elementType(source.ty) ?? bug(`forEach over a value of kind "${this.interner.get(source.ty).kind}"`);
    const label = this.newLabel();
    const item = this.newLocal(spec.item, elem);
    const index = spec.index === undefined ? null : this.newLocal(spec.index.name, spec.index.ty);
    this.push({ kind: "forEach", label, item, index, source, body: this.collect(() => body(item, index, label)), span });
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
  cell(cell: CellId, instance: Operand, ...projections: readonly Projection[]): Place {
    return makePlace(this.env, base.cell(cell, instance), projections);
  }

  /** The storage of a cell behind its unit's capability, from "reactive-lowered" on. */
  stored(cell: CellId, instance: Operand, ...projections: readonly Projection[]): Place {
    const { cap } = this.tables.units.get(this.tables.cells.get(cell).unit);
    return makePlace(this.env, base.cap(cap), [proj.unit(instance), proj.cell(cell), ...projections]);
  }

  static(id: StaticId, ...projections: readonly Projection[]): Place {
    return makePlace(this.env, base.static(id), projections);
  }

  /** A new place with the projections appended. */
  project(place: Place, ...projections: readonly Projection[]): Place {
    return project(this.env, place, ...projections);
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
