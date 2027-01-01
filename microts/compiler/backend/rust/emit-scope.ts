// The names and facts of one function while its body is written.

import type { CapId, LabelId, MirLocalId } from "../../support/ids.ts";
import type { CapMode, MirFn, MirLocal, MirStmt } from "../../mir/nodes.ts";
import { definiteInit, type InitFacts } from "../../mir/verify-init.ts";
import { calledFns, forEachPlace } from "../../mir/walk.ts";
import type { Expr, Stmt } from "./ast.ts";
import type { EmitContext } from "./emit-context.ts";
import { returnType } from "./emit-types.ts";
import { NameScope, snakeCase } from "./names.ts";

/** The name of a local that has none in the source. */
const TEMPORARY = "t";

export class FnScope {
  /** The statement that is being written; named by every failure. */
  stmt: MirStmt | null = null;
  /** Statements that have to run before the one that is being written. */
  before: Stmt[] = [];
  private readonly names: NameScope;
  private readonly locals = new Map<MirLocalId, string>();
  private readonly mutated: ReadonlySet<MirLocalId>;
  private readonly init: InitFacts;
  /** How many places start at each local. */
  private readonly uses = new Map<MirLocalId, number>();
  /** The values of the folded locals. */
  readonly folded = new Map<MirLocalId, Expr>();

  constructor(
    readonly cx: EmitContext,
    readonly fn: MirFn,
  ) {
    this.init = definiteInit(fn);
    // A local with the name of a function would hide it from the calls in its scope.
    const taken = [...fn.caps.map(({ cap }) => cx.names.cap(cap)), ...Array.from(calledFns(fn), (id) => cx.names.fn(id))];
    this.names = new NameScope(taken);
    this.mutated = mutatedLocals(fn, this.init);
    for (const stmt of this.init.before.keys()) {
      forEachPlace(stmt, fn, ({ base }) => {
        if (base.kind === "local") this.uses.set(base.local, (this.uses.get(base.local) ?? 0) + 1);
      });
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
    if (name === undefined) this.locals.set(id, (name = this.names.unique(snakeCase(this.info(id).name || TEMPORARY))));
    return name;
  }

  /**
   * The local of a `let` whose value can stand where the next statement uses it: one
   * without a name in the source that is the whole operand of a `return` or an `if` and
   * is used nowhere else. Null for any other pair of statements.
   */
  foldable(stmt: MirStmt, next: MirStmt | undefined): MirLocalId | null {
    if (stmt.kind !== "let" || stmt.value === null || next === undefined) return null;
    const { local } = stmt;
    const { name, binding } = this.info(local);
    const operand = next.kind === "if" ? next.cond : next.kind === "return" && this.fn.retRef === null && returnType(this.cx, this.fn, null) !== null ? next.value : null;
    if (name !== "" || binding !== "value" || operand === null || (operand.kind !== "copy" && operand.kind !== "move")) return null;
    const { base, proj } = operand.place;
    return base.kind === "local" && base.local === local && proj.length === 0 && this.uses.get(local) === 1 ? local : null;
  }

  /** The variable of a local that holds a value needs `mut`. */
  mutable(id: MirLocalId): boolean {
    return this.mutated.has(id);
  }

  /** A variable the program does not have. */
  temporary(name: string): string {
    return this.names.unique(name);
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

/**
 * The locals with a value of their own whose variable is written after its
 * initialisation, as a whole or in part, or lent exclusively. A write through a reference
 * changes the referent and not the variable.
 */
function mutatedLocals(fn: MirFn, init: InitFacts): ReadonlySet<MirLocalId> {
  const mutated = new Set<MirLocalId>();
  for (const { local } of init.overwrites) mutated.add(local);
  for (const stmt of init.before.keys()) {
    forEachPlace(stmt, fn, ({ base, proj }, access) => {
      const changes = access === "readWrite" || access === "borrowMut" || (access === "write" && proj.length > 0);
      if (changes && base.kind === "local") mutated.add(base.local);
    });
  }
  for (const local of mutated) if (fn.locals.get(local).binding !== "value") mutated.delete(local);
  return mutated;
}
