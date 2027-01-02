// The names and facts of one function while its body is written.

import type { CapId, LabelId, MirLocalId } from "../../support/ids.ts";
import type { CapMode, MirFn, MirLocal, MirStmt } from "../../mir/nodes.ts";
import { definiteInit, type InitFacts } from "../../mir/verify-init.ts";
import { bindsOf, calledFns, forEachPlace } from "../../mir/walk.ts";
import type { Stmt } from "./ast.ts";
import type { EmitContext } from "./emit-context.ts";
import { emptiedLocals } from "./held.ts";
import { NameScope, snakeCase } from "./names.ts";
import type { BodyFacts } from "./shape-effects.ts";

/** The name of a local that has none in the source. */
const TEMPORARY = "t";

export class FnScope {
  /** The statement that is being written; named by every failure. */
  stmt: MirStmt | null = null;
  /** Statements that have to run before the one that is being written. */
  before: Stmt[] = [];
  private readonly names: NameScope;
  private testedName: string | null = null;
  private readonly locals = new Map<MirLocalId, string>();
  private readonly mutated: ReadonlySet<MirLocalId>;
  private readonly init: InitFacts;
  /** The reference locals that a loop or a pattern binds: each has the type of a reference to the stored value, `&Text` or `&Vec<T>`. */
  private readonly toStored = new Set<MirLocalId>();
  readonly facts: BodyFacts = { moves: new WeakSet(), ordered: new WeakSet(), plain: new WeakSet(), onVec: new WeakSet(), variables: new Set(), temporaries: new Set(), mutable: new Set(), stored: new Set(), shared: new Set(), exclusive: new Set(), origins: new Map() };

  constructor(
    readonly cx: EmitContext,
    readonly fn: MirFn,
  ) {
    this.init = definiteInit(fn);
    // A local with the name of a function would hide it from the calls in its scope. One with the name of a static is an error.
    for (const { cap, mode } of fn.caps) (mode === "exclusive" ? this.facts.exclusive : this.facts.shared).add(cx.names.cap(cap));
    const taken = [...fn.caps.map(({ cap }) => cx.names.cap(cap)), ...Array.from(calledFns(fn), (id) => cx.names.fn(id)), ...cx.names.allStatics()];
    this.names = new NameScope(taken);
    this.mutated = mutatedLocals(cx, fn, this.init);
    for (const stmt of this.init.before.keys()) {
      for (const local of boundInPlace(stmt)) this.toStored.add(local);
    }
  }

  /** Control can reach the statement. Code after a `return`, which rustc would warn about, is left out. */
  reachable(stmt: MirStmt): boolean {
    return this.init.before.has(stmt);
  }

  info(id: MirLocalId): MirLocal {
    return this.fn.locals.get(id);
  }

  /** Names are given in the order of their first mention, which is the order of the source. */
  local(id: MirLocalId): string {
    let name = this.locals.get(id);
    if (name === undefined) {
      const { name: source, binding, ty } = this.info(id);
      this.locals.set(id, (name = this.names.unique(snakeCase(source || TEMPORARY))));
      this.facts.variables.add(name);
      if (source === "") this.facts.temporaries.add(name);
      if (this.mutated.has(id)) this.facts.mutable.add(name);
      const { kind } = this.cx.types.get(ty);
      if (binding !== "value" && this.toStored.has(id) && (kind === "str" || kind === "array")) this.facts.stored.add(name);
      if (binding !== "value") (binding === "mut" ? this.facts.exclusive : this.facts.shared).add(name);
    }
    return name;
  }

  /** The variable of a "ref" local of a text or an array type is a `Str` or a slice, and no reference to the stored value. */
  isSlice(id: MirLocalId): boolean {
    return this.info(id).binding === "ref" && !this.toStored.has(id);
  }

  /** The variable of a local that holds a value needs `mut`. */
  mutable(id: MirLocalId): boolean {
    return this.mutated.has(id);
  }

  /** A variable the program does not have. */
  temporary(name: string): string {
    const unique = this.names.unique(name);
    this.facts.variables.add(unique);
    this.facts.temporaries.add(unique);
    return unique;
  }

  /** The name of a text that is compared with those a pattern lists. The body of an arm does not see the one of a match around it. */
  tested(): string {
    return (this.testedName ??= this.names.unique("tested"));
  }

  label(id: LabelId): string {
    return `l${id}`;
  }

  /** How the function holds a capability. */
  capMode(cap: CapId): CapMode {
    return this.fn.caps.find((use) => use.cap === cap)?.mode ?? this.fail(`the function does not hold the capability "${this.cx.program.caps.get(cap).name}"`);
  }

  fail(message: string): never {
    return this.cx.fail(message, this.fn, this.stmt);
  }

  /** Writes a statement. `before` has what its parts put in front of it. */
  within<T>(stmt: MirStmt, write: () => T): { readonly before: readonly Stmt[]; readonly written: T } {
    const outer = { stmt: this.stmt, before: this.before };
    const before: Stmt[] = [];
    this.stmt = stmt;
    this.before = before;
    const written = write();
    this.stmt = outer.stmt;
    this.before = outer.before;
    return { before, written };
  }
}

/** The locals a statement binds to parts of a value, for which Rust infers the type. */
function boundInPlace(stmt: MirStmt): readonly MirLocalId[] {
  if (stmt.kind === "match" || stmt.kind === "unwrap") return bindsOf(stmt).map(({ local }) => local);
  if (stmt.kind === "forEach") return [stmt.item];
  return stmt.kind === "sortBy" ? [stmt.a, stmt.b] : [];
}

/**
 * The locals whose variable is written after its initialisation. For one with a value of its
 * own that is a write of the whole or of a part, and an exclusive loan. To move out of a link
 * or a nest is a write. Nothing is stored through a reference for reading, so what overwrites
 * such a local is another reference. A write of a "mut" local changes the referent and not
 * the variable.
 */
function mutatedLocals(cx: EmitContext, fn: MirFn, init: InitFacts): ReadonlySet<MirLocalId> {
  const mutated = new Set<MirLocalId>();
  for (const { local } of init.overwrites) mutated.add(local);
  for (const stmt of init.before.keys()) {
    forEachPlace(stmt, fn, ({ base, proj }, access) => {
      const changes = access === "readWrite" || access === "borrowMut" || (access === "write" && proj.length > 0);
      if (changes && base.kind === "local") mutated.add(base.local);
    });
    for (const local of emptiedLocals(cx, fn, stmt)) mutated.add(local);
  }
  const rebound = new Set(init.overwrites.map(({ local }) => local).filter((local) => fn.locals.get(local).binding === "ref"));
  for (const local of mutated) if (fn.locals.get(local).binding !== "value" && !rebound.has(local)) mutated.delete(local);
  return mutated;
}
