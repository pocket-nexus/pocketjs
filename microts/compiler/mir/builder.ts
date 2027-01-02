import type { Dialect } from "../hir/nodes.ts";
import { assert, bug, unreachable } from "../support/assert.ts";
import { IdMap, IndexVec } from "../support/ids.ts";
import type {
  CapId,
  CellId,
  DefId,
  FnId,
  HandlerId,
  MirLocalId,
  ModuleId,
  ReactionId,
  ShapeId,
  StaticId,
  SumId,
  TaskDefId,
  TyId,
  UnitId,
} from "../support/ids.ts";
import { NO_SPAN, type Span } from "../support/span.ts";
import type { TypeInterner } from "../types/interner.ts";
import { FnBuilder } from "./fn-builder.ts";
import type {
  Binding,
  CapDef,
  CapKind,
  CellDef,
  ChildSite,
  DepKey,
  EnumLayout,
  ExternModule,
  HandlerDef,
  HostExport,
  MirEntry,
  MirFn,
  MirFnRole,
  MirLocal,
  MirProgram,
  MirStatic,
  NewtypeLayout,
  NominalTypes,
  ReactionDef,
  RetRef,
  StructDef,
  SumDef,
  SumOrigin,
  SumVariant,
  TaskDef,
  UnionLayout,
  UnitDef,
} from "./nodes.ts";

export { base, dep, op, proj, rv, via } from "./construct.ts";
export {
  type ArmSpec,
  type BindSpec,
  type BoundLocals,
  FnBuilder,
  type ForEachSpec,
  type ForRangeSpec,
  type LocalOptions,
  type MatchOptions,
  type PayloadPattern,
  type SortBySpec,
} from "./fn-builder.ts";

interface Origin {
  readonly def: DefId | null;
  readonly span: Span;
}

const NO_ORIGIN: Origin = { def: null, span: NO_SPAN };

export interface ParamSpec {
  readonly name: string;
  readonly ty: TyId;
  readonly mutable?: boolean;
  /** The passing mode. Default: "value". */
  readonly binding?: Binding;
  readonly span?: Span;
}

/** `RetRef` before the parameters have ids: a parameter is given by its position. */
export type RetRefSpec = { readonly kind: "param"; readonly index: number } | Extract<RetRef, { readonly kind: "cap" }>;

export interface FnSpec {
  readonly name: string;
  readonly role: MirFnRole;
  readonly params?: readonly ParamSpec[];
  readonly ret: TyId;
  /** Default: null, the function returns a value. */
  readonly retRef?: RetRefSpec | null;
  readonly async?: boolean;
  readonly origin?: Origin;
}

export interface UnitSpec extends Pick<UnitDef, "name" | "kind" | "lexical" | "storage"> {
  /** The name of the unit's capability. Default: the name of the unit. */
  readonly capName?: string;
  readonly origin?: Origin;
}

export interface ReactionSpec extends Pick<ReactionDef, "name" | "unit" | "role" | "body" | "info"> {
  /** Default: null. */
  readonly refresh?: FnId | null;
  readonly mayRead?: readonly DepKey[];
  readonly mayWrite?: readonly DepKey[];
  /** Default true: a run may read a part of `mayRead`. */
  readonly dynamicDeps?: boolean;
  readonly span?: Span;
}

type WithSpan<T extends { readonly span: Span }> = Omit<T, "id" | "span"> & { readonly span?: Span };

/** A unit whose functions are not created yet: their signatures mention the unit. */
interface UnitDraft extends Omit<UnitDef, "link" | "setup" | "dispose"> {
  link: CellId | null;
  setup: FnId | null;
  dispose: FnId | null;
}

/**
 * A program under construction, in the phase "built".
 *
 * Definitions that refer to each other are created in two steps: a function is declared
 * with its signature and gets its body later, a unit gets its setup and dispose
 * functions, and a sum its variants. `finish` checks that every second step happened.
 */
export class MirBuilder {
  readonly types: NominalTypes = {
    structs: new IdMap(),
    enums: new IdMap(),
    unions: new IdMap(),
    newtypes: new IdMap(),
    sums: new IndexVec(),
  };
  readonly caps = new IndexVec<CapId, CapDef>();
  readonly units = new IndexVec<UnitId, UnitDraft>();
  readonly cells = new IndexVec<CellId, CellDef>();
  readonly reactions = new IndexVec<ReactionId, ReactionDef>();
  readonly tasks = new IndexVec<TaskDefId, TaskDef>();
  readonly handlers = new IndexVec<HandlerId, HandlerDef>();
  readonly fns = new IndexVec<FnId, MirFn>();
  readonly statics = new IndexVec<StaticId, MirStatic>();
  readonly externs: ExternModule[] = [];
  readonly exports: HostExport[] = [];
  private readonly openSums = new Set<SumId>();

  constructor(
    readonly interner: TypeInterner,
    readonly dialect: Dialect,
  ) {}

  // Nominal types

  addStruct(def: StructDef): void {
    assert(!this.types.structs.has(def.shape), `the struct "${def.name}" is defined twice`);
    this.types.structs.set(def.shape, def);
  }

  /** The struct of a shape: its fields in declaration order with their value types. */
  addStructOf(shape: ShapeId, name: string, boxed: ReadonlySet<string> = new Set()): TyId {
    const { declOrder } = this.interner.shape(shape);
    const fields = declOrder.map((field) => {
      const def = this.interner.fieldOf(shape, field) ?? bug(`the shape "${name}" has no field "${field}"`);
      return { name: field, ty: this.interner.valueType(def), boxed: boxed.has(field) };
    });
    this.addStruct({ shape, name, fields });
    return this.interner.object(shape);
  }

  addEnum(layout: EnumLayout): TyId {
    assert(!this.types.enums.has(layout.def), `the enum "${layout.name}" is defined twice`);
    const { variants } = this.interner.enumDef(layout.def);
    assert(variants.length === layout.variantNames.length, `the enum "${layout.name}" needs one name per variant`);
    this.types.enums.set(layout.def, layout);
    return this.interner.enumOf(layout.def);
  }

  addUnion(layout: UnionLayout): TyId {
    assert(!this.types.unions.has(layout.def), `the union "${layout.name}" is defined twice`);
    const { variants } = this.interner.unionDef(layout.def);
    assert(variants.length === layout.variantNames.length, `the union "${layout.name}" needs one name per variant`);
    this.types.unions.set(layout.def, layout);
    return this.interner.unionOf(layout.def);
  }

  addNewtype(layout: NewtypeLayout): TyId {
    assert(!this.types.newtypes.has(layout.def), `the newtype "${layout.name}" is defined twice`);
    this.types.newtypes.set(layout.def, layout);
    return this.interner.newtypeOf(layout.def);
  }

  /** A sum whose variants mention the sum itself is declared first and defined later. */
  declareSum(name: string, origin: SumOrigin): SumId {
    const id = this.types.sums.pushWith((id): SumDef => ({ id, name, origin, variants: [] }));
    this.openSums.add(id);
    return id;
  }

  defineSum(id: SumId, variants: readonly SumVariant[]): TyId {
    const sum = this.types.sums.get(id);
    assert(this.openSums.delete(id), `the sum "${sum.name}" is defined twice`);
    this.types.sums.set(id, { ...sum, variants });
    return this.interner.sum(id);
  }

  addSum(name: string, origin: SumOrigin, variants: readonly SumVariant[]): SumId {
    const id = this.declareSum(name, origin);
    this.defineSum(id, variants);
    return id;
  }

  // State

  addCap(name: string, kind: CapKind): CapId {
    return this.caps.pushWith((id) => ({ id, name, kind }));
  }

  /**
   * Creates the unit, its capability and, when the lexical unit can have several
   * instances, the `link` cell as its first cell. `defineUnit` adds the functions.
   */
  declareUnit({ name, kind, lexical, storage, capName = name, origin = NO_ORIGIN }: UnitSpec): UnitId {
    const id = this.units.pushWith((unit) => ({
      id: unit,
      name,
      kind,
      lexical,
      link: null,
      storage,
      cap: this.addCap(capName, { kind: "unit", unit }),
      origin,
      cells: [],
      reactions: [],
      tasks: [],
      children: [],
      setup: null,
      dispose: null,
    }));
    if (lexical !== null && this.units.get(lexical).storage.kind !== "singleton") {
      const ty = this.interner.unitref(lexical);
      this.units.get(id).link = this.addCell({ name: "link", unit: id, ty, kind: { kind: "link" }, span: origin.span });
    }
    return id;
  }

  /** The link cell of a unit that has one. */
  linkOf(unit: UnitId): CellId {
    const { link, name } = this.units.get(unit);
    return link ?? bug(`the unit "${name}" has no link cell`);
  }

  defineUnit(id: UnitId, fns: { readonly setup: FnId; readonly dispose: FnId }): void {
    const unit = this.units.get(id);
    assert(unit.setup === null && unit.dispose === null, `the unit "${unit.name}" is defined twice`);
    unit.setup = fns.setup;
    unit.dispose = fns.dispose;
  }

  addChild(parent: UnitId, site: ChildSite): void {
    this.units.get(parent).children.push(site);
  }

  /** Cells, reactions and tasks are added to the lists of their unit, in creation order. */
  addCell({ span = NO_SPAN, ...cell }: WithSpan<CellDef>): CellId {
    const id = this.cells.pushWith((id) => ({ id, ...cell, span }));
    this.units.get(cell.unit).cells.push(id);
    return id;
  }

  addReaction({ name, unit, role, body, info, refresh = null, mayRead = [], mayWrite = [], dynamicDeps = true, span = NO_SPAN }: ReactionSpec): ReactionId {
    const id = this.reactions.pushWith((id) => ({
      id,
      name,
      unit,
      role,
      body,
      refresh,
      mayRead: [...mayRead],
      mayWrite: [...mayWrite],
      dynamicDeps,
      info,
      span,
    }));
    this.units.get(unit).reactions.push(id);
    return id;
  }

  addTask(task: Pick<TaskDef, "name" | "unit" | "fn" | "result">): TaskDefId {
    const id = this.tasks.pushWith((id) => ({ id, ...task, state: null, cell: null, resume: null }));
    this.units.get(task.unit).tasks.push(id);
    return id;
  }

  addHandler({ span = NO_SPAN, ...handler }: WithSpan<HandlerDef>): HandlerId {
    return this.handlers.pushWith((id) => ({ id, ...handler, span }));
  }

  addStatic(def: Omit<MirStatic, "id">): StaticId {
    return this.statics.pushWith((id) => ({ id, ...def }));
  }

  /** Creates the module's capability. Its functions are declared with `declareExternFn`. */
  addExtern(module: ModuleId, name: string, capName = name): ExternModule {
    const extern: ExternModule = { module, name, cap: this.addCap(capName, { kind: "extern", module }), fns: [] };
    this.externs.push(extern);
    return extern;
  }

  addExport(entry: HostExport): void {
    this.exports.push(entry);
  }

  // Functions

  /** Creates a function with its parameters as its first locals. A call may refer to it from here on. */
  declareFn({ name, role, params = [], ret, retRef = null, async = false, origin = NO_ORIGIN }: FnSpec): FnId {
    const locals = new IndexVec<MirLocalId, MirLocal>();
    const paramIds = params.map(({ name, ty, mutable = false, binding = "value", span = origin.span }) =>
      locals.push({ name, ty, mutable, binding, span }),
    );
    return this.fns.pushWith((id) => ({
      id,
      name,
      role,
      origin,
      async,
      caps: [],
      params: paramIds,
      ret,
      retRef: retRef && resolveRetRef(retRef, paramIds, name),
      locals,
      labelCount: 0,
      body: null,
    }));
  }

  declareExternFn(extern: ExternModule, spec: Omit<FnSpec, "role">): FnId {
    const id = this.declareFn({ ...spec, role: "extern" });
    extern.fns.push(id);
    return id;
  }

  /** Builds the body of a declared function. The callback receives its parameters after the builder. */
  defineFn(id: FnId, fill: (f: FnBuilder, ...params: MirLocalId[]) => void): void {
    const f = this.fnBuilder(id);
    f.define(() => fill(f, ...f.fn.params));
  }

  addFn(spec: FnSpec, fill: (f: FnBuilder, ...params: MirLocalId[]) => void): FnId {
    const id = this.declareFn(spec);
    this.defineFn(id, fill);
    return id;
  }

  fnBuilder(id: FnId): FnBuilder {
    return new FnBuilder(this.interner, this, this.fns.get(id));
  }

  /** The program. Entry functions that a pass generates later are null by default. */
  finish(entry: Pick<MirEntry, "init"> & Partial<MirEntry>): MirProgram {
    const [openSum] = this.openSums;
    if (openSum !== undefined) bug(`the sum "${this.types.sums.get(openSum).name}" is declared but not defined`);
    for (const fn of this.fns) assert(fn.role === "extern" || fn.body !== null, `the function "${fn.name}" has no body`);
    return {
      phase: "built",
      dialect: this.dialect,
      types: this.types,
      caps: this.caps,
      units: this.units.map(finishUnit),
      cells: this.cells,
      reactions: this.reactions,
      tasks: this.tasks,
      handlers: this.handlers,
      fns: this.fns,
      statics: this.statics,
      externs: this.externs,
      exports: this.exports,
      entry: { unmount: null, runReaction: null, runHandler: null, resumeTask: null, ...entry },
    };
  }
}

function finishUnit({ setup, dispose, ...unit }: UnitDraft): UnitDef {
  if (setup === null || dispose === null) return bug(`the unit "${unit.name}" has no setup or dispose function`);
  return { ...unit, setup, dispose };
}

function resolveRetRef(spec: RetRefSpec, params: readonly MirLocalId[], fn: string): RetRef {
  switch (spec.kind) {
    case "param":
      return { kind: "param", local: params[spec.index] ?? bug(`the function "${fn}" has no parameter ${spec.index}`) };
    case "cap":
      return spec;
    default:
      return unreachable(spec, "reference result");
  }
}
