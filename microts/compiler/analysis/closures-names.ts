// The expressions that can name a function without a run-time value, and the variables a
// lambda captures. Both depend on which bindings are static, so both are functions of a
// predicate over subjects; the escape analysis evaluates them while it narrows that set.

import type { HirDef, HirExpr, HirFnDef, HirProgram } from "../hir/nodes.ts";
import { unreachable } from "../support/assert.ts";
import type { DefId, LocalId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { StaticTarget } from "./closure-facts.ts";
import { isWithin, type NameExpr, type NameSite, type ProgramUses } from "./closures-uses.ts";
import { isHostCallable } from "./host-exports.ts";

/**
 * What can be static: a lambda definition or a module-level binding (numbered by its
 * `DefId`), a parameter or a local (numbered after the definitions).
 */
export type Subject = number;

export class StaticNames {
  /** Parameters of function type of definitions whose calls are all in the program and finish before they return. */
  readonly params: ReadonlySet<LocalId>;
  /** What a binding that is never reassigned stands for, by subject. */
  private readonly bound = new Map<Subject, StaticTarget>();
  private readonly localIds: readonly LocalId[];

  constructor(
    private readonly program: HirProgram,
    private readonly types: TypeInterner,
    private readonly uses: ProgramUses,
  ) {
    this.localIds = [...program.locals.ids()];
    const inits = this.initialisers();
    const external = this.calledFromOutside(inits);
    this.params = this.candidateParams(external);
    for (const subject of inits.keys()) {
      const target = follow(subject, inits, (init) => this.resolve(init));
      if (target !== null) this.bound.set(subject, target);
    }
    // The code of a module-level binding is used where the locals around its lambda do not exist.
    const free = this.freeVariables((subject) => this.bound.has(subject) && subject >= program.defs.length);
    for (const [subject, target] of [...this.bound]) {
      if (subject < program.defs.length && target.kind === "lambda" && (free.get(target.def)?.size ?? 0) > 0) this.bound.delete(subject);
    }
  }

  get subjectCount(): number {
    return this.program.defs.length + this.program.locals.length;
  }

  ofDef(def: DefId): Subject {
    return def;
  }

  ofLocal(local: LocalId): Subject {
    return this.program.defs.length + local;
  }

  /** The local a subject is; null for a definition. */
  localOf(subject: Subject): LocalId | null {
    return subject < this.program.defs.length ? null : this.localIds[subject - this.program.defs.length] ?? null;
  }

  /** What a binding that may be static stands for. */
  binding(subject: Subject): StaticTarget | null {
    return this.bound.get(subject) ?? null;
  }

  /** The subject an expression names; null for an `fnRef`, which is always static, and for everything that cannot be. */
  subject(expr: NameExpr): Subject | null {
    switch (expr.kind) {
      case "lambda":
        return this.ofDef(expr.def);
      case "global":
        return this.bound.has(this.ofDef(expr.def)) ? this.ofDef(expr.def) : null;
      case "local": {
        const subject = this.ofLocal(expr.local);
        return this.params.has(expr.local) || this.bound.has(subject) ? subject : null;
      }
      case "fnRef":
        return null;
      default:
        return unreachable(expr, "name");
    }
  }

  /** The function an expression names when the subjects admitted by `isStatic` are static. */
  target(expr: HirExpr, isStatic: (subject: Subject) => boolean): StaticTarget | null {
    switch (expr.kind) {
      case "lambda":
        return isStatic(this.ofDef(expr.def)) ? { kind: "lambda", def: expr.def } : null;
      case "fnRef":
        return { kind: "function", def: expr.def };
      case "global": {
        const subject = this.ofDef(expr.def);
        return isStatic(subject) ? this.binding(subject) : null;
      }
      case "local": {
        const subject = this.ofLocal(expr.local);
        if (!isStatic(subject)) return null;
        return this.params.has(expr.local) ? { kind: "param", param: expr.local } : this.binding(subject);
      }
      default:
        // The value of any other expression is not followed: it is a closure at run time.
        return null;
    }
  }

  /** The function a callee or a callback names: as `target`, and a lambda node names its definition also when the lambda escapes. */
  callee(expr: HirExpr, isStatic: (subject: Subject) => boolean): StaticTarget | null {
    return expr.kind === "lambda" ? { kind: "lambda", def: expr.def } : this.target(expr, isStatic);
  }

  /** The parameter of a definition at a position, when it may be non-escaping. */
  paramOf(target: StaticTarget, index: number): LocalId | null {
    if (target.kind === "param") return null;
    const def = this.program.defs.get(target.def);
    const param = def.kind === "fn" ? def.params[index] : undefined;
    return param !== undefined && this.params.has(param.local) ? param.local : null;
  }

  /**
   * The free variables of every lambda and thunk: the locals it names and the free variables
   * of the lambdas it names, without its own locals. A binding admitted by `isStatic` is not
   * a variable: naming it is naming what it stands for.
   */
  freeVariables(isStatic: (subject: Subject) => boolean): ReadonlyMap<DefId, ReadonlySet<LocalId>> {
    const free = new Map<DefId, Set<LocalId>>();
    /** The lambdas that name each lambda. */
    const namedBy = new Map<DefId, Set<DefId>>();
    for (const def of this.program.defs) {
      if (!isLambda(def)) continue;
      free.set(def.id, new Set());
      namedBy.set(def.id, new Set());
    }
    const added: { readonly fn: DefId; readonly local: LocalId }[] = [];
    const addLocal = (fn: DefId, local: LocalId): void => {
      const set = free.get(fn);
      if (set === undefined || set.has(local) || this.program.locals.get(local).owner === fn) return;
      set.add(local);
      added.push({ fn, local });
    };
    for (const { expr, fn } of this.uses.names) {
      const target = this.callee(expr, isStatic);
      if (target === null) {
        if (expr.kind === "local") addLocal(fn, expr.local);
      } else if (target.kind === "param") addLocal(fn, target.param);
      else if (target.kind === "lambda") namedBy.get(target.def)?.add(fn);
    }
    // A local of a function nested in `def` is never free in it: only that function and
    // those it contains name the local, and the set of its owner leaves it out.
    // The loop visits what it adds: each variable of each lambda is passed on once.
    for (const { fn, local } of added) for (const other of namedBy.get(fn) ?? []) addLocal(other, local);
    return new Map([...free].map(([def, locals]) => [def, new Set([...locals].sort((a, b) => a - b))]));
  }

  private ofName(init: NameExpr): StaticTarget | Subject {
    switch (init.kind) {
      case "lambda":
        return { kind: "lambda", def: init.def };
      case "fnRef":
        return { kind: "function", def: init.def };
      case "global":
        return this.ofDef(init.def);
      case "local":
        return this.ofLocal(init.local);
      default:
        return unreachable(init, "name");
    }
  }

  private resolve(init: NameExpr): StaticTarget | Subject {
    return init.kind === "local" && this.params.has(init.local) ? { kind: "param", param: init.local } : this.ofName(init);
  }

  private initialisers(): ReadonlyMap<Subject, NameExpr> {
    const inits = new Map<Subject, NameExpr>();
    for (const { expr, use } of this.uses.names) {
      if (this.types.get(expr.ty).kind !== "fn") continue;
      if (use.kind === "bindLocal") inits.set(this.ofLocal(use.local), expr);
      if (use.kind === "bindGlobal") inits.set(this.ofDef(use.def), expr);
    }
    return inits;
  }

  /**
   * Functions called by the host or by the runtime of a dialect. An export the host cannot
   * call has its calls in the program.
   */
  private calledFromOutside(inits: ReadonlyMap<Subject, NameExpr>): ReadonlySet<DefId> {
    const out = new Set<DefId>(this.uses.components);
    for (const def of this.program.defs) if (def.kind === "fn" && def.role === "sfc-setup") out.add(def.id);
    if (this.program.entry.kind === "app") return out;
    for (const exported of this.program.modules.get(this.program.entry.module).exports.values()) {
      const target = this.program.defs.get(exported).kind === "global" ? follow(exported, inits, (init) => this.ofName(init)) : null;
      const def = this.program.defs.get(target === null || target.kind === "param" ? exported : target.def);
      if (def.kind === "fn" && isHostCallable(this.program, this.types, def)) out.add(def.id);
    }
    return out;
  }

  private candidateParams(external: ReadonlySet<DefId>): ReadonlySet<LocalId> {
    const out = new Set<LocalId>();
    for (const def of this.program.defs) {
      if (def.kind !== "fn" || def.async || external.has(def.id)) continue;
      for (const { local } of def.params) if (this.types.get(this.program.locals.get(local).ty).kind === "fn") out.add(local);
    }
    return out;
  }
}

/**
 * Follows a binding to the function or parameter it stands for. `step` gives the function an
 * initialiser names, or the binding to go on with. Two modules can initialise bindings from
 * each other: such a binding stands for no function.
 */
function follow(from: Subject, inits: ReadonlyMap<Subject, NameExpr>, step: (init: NameExpr) => StaticTarget | Subject): StaticTarget | null {
  const seen = new Set<Subject>();
  for (let at = from; !seen.has(at); ) {
    seen.add(at);
    const init = inits.get(at);
    if (init === undefined) return null;
    const next = step(init);
    if (typeof next !== "number") return next;
    at = next;
  }
  return null;
}

export function isLambda(def: HirDef): def is HirFnDef {
  return def.kind === "fn" && (def.role === "lambda" || def.role === "thunk");
}

/** Whether a name of a lambda denotes the closure being run: it is in the body of the definition or of a lambda nested in it. */
export function namesRunning(program: HirProgram, site: NameSite): boolean {
  return site.expr.kind === "lambda" && isWithin(program, site.fn, site.expr.def);
}
