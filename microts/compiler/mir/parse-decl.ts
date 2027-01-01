// The program tables besides the nominal types and the functions. Every reference
// resolves from the index, so each table is read on its own, in text order.

import { unreachable } from "../support/assert.ts";
import { type AnyId, type CapId, type CellId, type HandlerId, idOf, IndexVec, type ModuleId, type ReactionId, type StaticId, type TaskDefId, type UnitId } from "../support/ids.ts";
import type {
  CapDef,
  CapKind,
  CellDef,
  CellEquals,
  CellKind,
  ChildSite,
  DepKey,
  DepStep,
  DepVia,
  ExternModule,
  HandlerDef,
  HostExport,
  MirEntry,
  MirStatic,
  ReactionDef,
  TaskDef,
  UnitDef,
  UnitStorage,
} from "./nodes.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { Cursor } from "./parse-cursor.ts";
import type { ConstParser } from "./parse-expr.ts";
import type { DeclSite, DeclTable, RefParser } from "./parse-index.ts";
import type { TypeParser } from "./parse-type.ts";
import { CHILD_VIAS, DIALECTS, FIRST_RUNS, FLUSHES, HANDLER_SOURCES, REACTION_ROLES, UNIT_KINDS } from "./parse-words.ts";

const CAP_KINDS = { unit: true, ui: true, sched: true, host: true, extern: true } as const satisfies Record<CapKind["kind"], true>;
const STORAGES = { singleton: true, pool: true, arena: true } as const satisfies Record<UnitStorage["kind"], true>;
const CELL_KINDS = {
  signal: true, ref: true, reactive: true, memo: true, computed: true, plain: true, prop: true, node: true, link: true, rowItem: true, reactionState: true,
} as const satisfies Record<CellKind["kind"], true>;
const DEPTHS = { deep: true, shallow: true } as const;
const ROW_STORAGES = { lent: true, owned: true } as const satisfies Record<Extract<CellKind, { readonly kind: "rowItem" }>["storage"], true>;
const DEP_VIAS = { self: true, up: true, singleton: true, dynamic: true } as const satisfies Record<DepVia["kind"], true>;
const STATIC_VALUES = { const: true, bytes: true } as const;
const EXPORTS = { state: true, fn: true } as const satisfies Record<HostExport["kind"], true>;

type Recover = (run: () => void) => void;

export class DeclParser {
  readonly caps = new IndexVec<CapId, CapDef>();
  readonly units = new IndexVec<UnitId, UnitDef>();
  readonly cells = new IndexVec<CellId, CellDef>();
  readonly reactions = new IndexVec<ReactionId, ReactionDef>();
  readonly tasks = new IndexVec<TaskDefId, TaskDef>();
  readonly handlers = new IndexVec<HandlerId, HandlerDef>();
  readonly statics = new IndexVec<StaticId, MirStatic>();
  readonly externs: ExternModule[] = [];
  readonly exports: HostExport[] = [];
  entry: MirEntry | null = null;

  constructor(
    private readonly cursor: Cursor,
    private readonly refs: RefParser,
    private readonly types: TypeParser,
    private readonly consts: ConstParser,
    private readonly interner: TypeInterner,
  ) {}

  /** After a failure the tables lack entries and the program is not built. */
  declarations(recover: Recover): void {
    const { cursor, refs } = this;
    const { index } = refs;
    const each = <I extends AnyId, D>(table: DeclTable<I>, into: IndexVec<I, D>, read: (id: I, site: DeclSite) => D) => {
      for (const [id, site] of table.sites.entries()) recover(() => void into.push(cursor.at(site.rest, () => this.line(() => read(id, site)))));
    };
    each(index.caps, this.caps, (id, { name }) => ({ id, name, kind: this.capKind() }));
    each(index.units, this.units, (id, site) => this.unit(id, site));
    each(index.cells, this.cells, (id, site) => this.cell(id, site));
    each(index.reactions, this.reactions, (id, site) => this.reaction(id, site));
    each(index.tasks, this.tasks, (id, { name }) => this.task(id, name));
    each(index.handlers, this.handlers, (id, site) => this.handler(id, site));
    each(index.statics, this.statics, (id, { name }) => this.static(id, name));
    for (const at of index.externs) recover(() => void this.externs.push(cursor.at(at, () => this.line(() => this.extern()))));
    for (const at of index.exports) recover(() => void this.exports.push(cursor.at(at, () => this.line(() => this.export()))));
    recover(() => this.readEntry());
  }

  private readEntry(): void {
    const { cursor } = this;
    const [first, second] = this.refs.index.entries;
    if (first === undefined) return cursor.expected("an entry declaration");
    if (second !== undefined) return cursor.at(second, () => cursor.fail("the program has an entry already", cursor.peek(-1)));
    this.entry = cursor.at(first, () => this.line(() => this.entryFns()));
  }

  private line<T>(read: () => T): T {
    const value = read();
    this.cursor.endOfLine();
    return value;
  }

  // State

  private capKind(): CapKind {
    const kind = this.cursor.choice(CAP_KINDS, "the kind of a capability");
    switch (kind) {
      case "unit":
        return { kind, unit: this.unitRef() };
      case "extern":
        return { kind, module: this.moduleId() };
      case "ui":
      case "sched":
      case "host":
        return { kind };
      default:
        return unreachable(kind, "capability");
    }
  }

  private unit(id: UnitId, { name, head }: DeclSite): UnitDef {
    const { cursor, refs } = this;
    const { index } = refs;
    const span = cursor.spanFrom(head);
    cursor.punct("{");
    cursor.endOfLine();
    const kind = this.property("kind", () => cursor.choice(UNIT_KINDS, "the kind of a unit"));
    const lexical = this.optional("lexical", () => this.unitRef());
    const link = this.optional("link", () => this.cellRef());
    const storage = this.property("storage", () => this.storage());
    const cap = this.property("cap", () => refs.cap());
    const cells = this.optional("cells", () => cursor.series(() => this.cellRef())) ?? [];
    const reactions = this.optional("reactions", () => cursor.series(() => refs.ref(index.reactions))) ?? [];
    const tasks = this.optional("tasks", () => cursor.series(() => refs.ref(index.tasks))) ?? [];
    const children: ChildSite[] = [];
    while (cursor.isWord("child")) children.push(this.property("child", () => this.child()));
    const setup = this.property("setup", () => refs.fn());
    const dispose = this.property("dispose", () => refs.fn());
    const def = this.optional("def", () => idOf<NonNullable<UnitDef["origin"]["def"]>>(cursor.count("the id of a definition")));
    cursor.punct("}");
    return { id, name, kind, lexical, link, storage, cap, origin: { def, span }, cells, reactions, tasks, children, setup, dispose };
  }

  private storage(): UnitStorage {
    const { cursor } = this;
    const kind = cursor.choice(STORAGES, "the storage of a unit");
    if (kind !== "pool") return { kind };
    cursor.punct("(");
    const capacity = cursor.count("the capacity of the pool");
    cursor.punct(")");
    return { kind, capacity };
  }

  private child(): ChildSite {
    const unit = this.unitRef();
    this.cursor.word("via");
    const via = this.cursor.choice(CHILD_VIAS, "how the unit mounts the child");
    return { unit, via, controller: this.cursor.takeWord("controller") ? this.reactionRef() : null };
  }

  private cell(id: CellId, { name, head }: DeclSite): CellDef {
    const { cursor } = this;
    const ty = this.annotation();
    const unit = this.keyed("unit", () => this.unitRef());
    const kind = this.keyed("kind", () => this.cellKind());
    return { id, name, unit, ty, kind, span: cursor.spanFrom(head) };
  }

  private cellKind(): CellKind {
    const { cursor } = this;
    const kind = cursor.choice(CELL_KINDS, "the kind of a cell");
    switch (kind) {
      case "signal":
        return this.parenthesized(() => ({ kind, equals: this.equals() }));
      case "ref":
      case "reactive":
        return this.parenthesized(() => ({ kind, deep: cursor.choice(DEPTHS, "the depth of the cell") === "deep" }));
      case "memo":
        return this.parenthesized(() => {
          const reaction = this.reactionRef();
          cursor.punct(",");
          return { kind, reaction, equals: this.equals() };
        });
      case "computed":
      case "reactionState":
        return this.parenthesized(() => ({ kind, reaction: this.reactionRef() }));
      case "rowItem":
        return this.parenthesized(() => ({ kind, storage: cursor.choice(ROW_STORAGES, "the storage of a row item") }));
      case "plain":
      case "prop":
      case "node":
      case "link":
        return { kind };
      default:
        return unreachable(kind, "cell kind");
    }
  }

  private equals(): CellEquals {
    const { cursor } = this;
    if (cursor.isPunct("@")) return { kind: "fn", fn: this.refs.fn() };
    if (cursor.takeWord("identity")) return { kind: "identity" };
    if (cursor.takeWord("never")) return { kind: "never" };
    return cursor.expected('"identity", "never" or a function');
  }

  private reaction(id: ReactionId, { name, head }: DeclSite): ReactionDef {
    const { cursor } = this;
    const span = cursor.spanFrom(head);
    cursor.punct("{");
    cursor.endOfLine();
    const unit = this.property("unit", () => this.unitRef());
    const role = this.property("role", () => cursor.choice(REACTION_ROLES, "the role of a reaction"));
    const body = this.property("body", () => this.refs.fn());
    const refresh = this.optional("refresh", () => this.refs.fn());
    const mayRead = this.optional("reads", () => cursor.series(() => this.depKey())) ?? [];
    const mayWrite = this.optional("writes", () => cursor.series(() => this.depKey())) ?? [];
    const dynamicDeps = this.property("dynamicDeps", () => cursor.bool("a truth value"));
    const info = this.property("info", () => this.info());
    cursor.punct("}");
    return { id, name, unit, role, body, refresh, mayRead, mayWrite, dynamicDeps, info, span };
  }

  private depKey(): DepKey {
    const { cursor } = this;
    const cell = this.cellRef();
    cursor.punct("@");
    const via = this.depVia();
    const path: DepStep[] = [];
    for (;;) {
      if (cursor.takePunct(".")) path.push({ kind: "field", name: cursor.name("the name of a field") });
      else if (cursor.takePunct("[")) path.push(this.elementStep());
      else return { cell, via, path };
    }
  }

  private depVia(): DepVia {
    const kind = this.cursor.choice(DEP_VIAS, "where the instance of the cell is");
    return kind === "up" ? this.parenthesized(() => ({ kind, levels: this.cursor.count("the number of links") })) : { kind };
  }

  /** `[*]` or `[length]` after the "[". */
  private elementStep(): DepStep {
    const { cursor } = this;
    const step: DepStep = cursor.takePunct("*") ? { kind: "elem" } : cursor.takeWord("length") ? { kind: "length" } : cursor.expected('"*" or "length"');
    cursor.punct("]");
    return step;
  }

  private info(): ReactionDef["info"] {
    const { cursor } = this;
    const flag = (word: string) => this.assigned(word, () => cursor.bool("a truth value"));
    const dialect = cursor.choice(DIALECTS, "a dialect");
    switch (dialect) {
      case "solid": {
        const firstRun = this.assigned("firstRun", () => cursor.choice(FIRST_RUNS, "the time of the first run"));
        return { dialect, firstRun, explicitDeps: flag("explicitDeps"), defer: flag("defer") };
      }
      case "vue": {
        const flush = this.assigned("flush", () => cursor.choice(FLUSHES, "a flush timing"));
        return { dialect, flush, explicitDeps: flag("explicitDeps"), immediate: flag("immediate"), once: flag("once") };
      }
      default:
        return unreachable(dialect, "dialect");
    }
  }

  private task(id: TaskDefId, name: string): TaskDef {
    const { cursor, refs } = this;
    const unit = this.keyed("unit", () => this.unitRef());
    const fn = this.keyed("fn", () => refs.fn());
    const result = this.keyed("result", () => this.types.type());
    let state: TaskDef["state"] = null;
    if (cursor.takeWord("state")) {
      const at = cursor.peek();
      const ty = this.interner.get(this.types.type());
      if (ty.kind !== "sum") return cursor.fail(`the state of a task is a sum, not "${ty.kind}"`, at);
      state = ty.def;
    }
    const cell = cursor.takeWord("cell") ? this.cellRef() : null;
    return { id, name, unit, fn, state, cell, resume: cursor.takeWord("resume") ? refs.fn() : null, result };
  }

  private handler(id: HandlerId, { name, head }: DeclSite): HandlerDef {
    const { cursor } = this;
    const unit = this.keyed("unit", () => this.unitRef());
    const fn = this.keyed("fn", () => this.refs.fn());
    const source = this.keyed("on", () => cursor.choice(HANDLER_SOURCES, "the source of an event"));
    return { id, name, unit, fn, source, event: cursor.string("the name of the event, a string"), span: cursor.spanFrom(head) };
  }

  // Statics, externs, exports, entry

  private static(id: StaticId, name: string): MirStatic {
    const { cursor } = this;
    const ty = this.annotation();
    cursor.punct("=");
    const kind = cursor.choice(STATIC_VALUES, "the value of a static");
    if (kind === "bytes") return { id, name, ty, value: { kind, path: cursor.string("the path of a file, a string") } };
    return { id, name, ty, value: { kind, value: this.consts.tree() } };
  }

  private extern(): ExternModule {
    const { cursor, refs } = this;
    const name = cursor.name("the name of a module");
    const module = this.keyed("module", () => this.moduleId());
    const cap = this.keyed("cap", () => refs.cap());
    cursor.punct("{");
    return { module, name, cap, fns: cursor.list("}", () => refs.fn()) };
  }

  private export(): HostExport {
    const { cursor, refs } = this;
    const kind = cursor.choice(EXPORTS, "what is exported");
    const name = cursor.name("the name of the export");
    cursor.punct("=");
    if (kind === "fn") return { kind, name, fn: refs.fn() };
    const cell = this.cellRef();
    return { kind, name, cell, writable: cursor.takeWord("writable") };
  }

  private entryFns(): MirEntry {
    const fn = (word: string) => this.assigned(word, () => this.refs.fn());
    const optional = (word: string) => (this.cursor.isWord(word) ? fn(word) : null);
    return {
      init: fn("init"),
      unmount: optional("unmount"),
      runReaction: optional("runReaction"),
      runHandler: optional("runHandler"),
      resumeTask: optional("resumeTask"),
    };
  }

  // Parts

  private unitRef(): UnitId {
    return this.refs.ref(this.refs.index.units);
  }

  private cellRef(): CellId {
    return this.refs.ref(this.refs.index.cells);
  }

  private reactionRef(): ReactionId {
    return this.refs.ref(this.refs.index.reactions);
  }

  private moduleId(): ModuleId {
    return idOf<ModuleId>(this.cursor.count("the id of a module"));
  }

  private annotation(): MirStatic["ty"] {
    this.cursor.punct(":");
    return this.types.type();
  }

  /** `word value` */
  private keyed<T>(word: string, value: () => T): T {
    this.cursor.word(word);
    return value();
  }

  /** `word=value` */
  private assigned<T>(word: string, value: () => T): T {
    this.cursor.word(word);
    this.cursor.punct("=");
    return value();
  }

  /** `word value` on a line of its own. */
  private property<T>(word: string, value: () => T): T {
    return this.line(() => this.keyed(word, value));
  }

  private optional<T>(word: string, value: () => T): T | null {
    return this.cursor.isWord(word) ? this.property(word, value) : null;
  }

  private parenthesized<T>(inside: () => T): T {
    this.cursor.punct("(");
    const value = inside();
    this.cursor.punct(")");
    return value;
  }
}
