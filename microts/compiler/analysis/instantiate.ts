/**
 * Monomorphisation: a generic program becomes one in which every definition is for
 * concrete types.
 *
 * The result is a new `HirProgram`. It has one definition per definition and type
 * arguments that the roots reach: the module initialisers in evaluation order, then the
 * entry component of an application or the exports of the entry module. A lambda or a
 * thunk is instantiated with the instance that contains it, so it has one definition per
 * containing instance and, for a generic nested function, per list of type arguments.
 * No type of the result contains a type parameter and every `typeArgs` list is empty.
 *
 * Definitions are numbered in the order the walk reaches them, depth first: the references
 * of a body in evaluation order, then the bodies they lead to. Two runs give one result.
 *
 * Type arguments of a recursion that grow at every level need instances without end. The
 * walk stops where one definition is nested `MAX_NESTING` times in its own instances.
 * Every endless walk reaches that: the program has finitely many definitions, so some
 * definition recurs on an endless path. Depth-first order reaches it before the number of
 * instances can grow with the branching of the recursion.
 *
 * Without a recursion the number of instances is finite and can double with every level of
 * calls. The walk ends where one definition has more than `instance-limit.ts` allows.
 */

import { assert, bug, unreachable } from "../support/assert.ts";
import type { Diagnostics } from "../support/diag.ts";
import { type DefId, type ExprId, IdMap, idOf, IndexVec, type LocalId, type ModuleId, type TyId } from "../support/ids.ts";
import { Interner } from "../support/intern.ts";
import type { Span } from "../support/span.ts";
import type { TypeInterner } from "../types/interner.ts";
import { type Words, wordOps } from "../types/keys.ts";
import { printTy } from "../types/print.ts";
import type { HirDef, HirEntry, HirExpr, HirFnDef, HirLocal, HirModule, HirProgram } from "../hir/nodes.ts";
import { TypeQuery } from "../hir/verify-types.ts";
import { InstanceCounts, limitProblem } from "./instance-limit.ts";
import { enclosing, type Instance, InstanceCloner, type InstanceHost } from "./instantiate-body.ts";
import type { FormProblem } from "./instantiate-forms.ts";

/**
 * How often one definition may be instantiated inside its own instances. A function that calls
 * itself with a larger type argument has no last instance, and is reported when it reaches the
 * bound (MT7040). A chain of different functions does not count.
 */
export const MAX_NESTING = 64;

/** Where a definition of the monomorphic program comes from. */
export interface InstanceOrigin {
  /** The definition in the generic program. */
  readonly def: DefId;
  /** The arguments for the type parameters of that definition. Those of the functions around it are with its `parent`. */
  readonly typeArgs: readonly TyId[];
}

export interface Monomorphic {
  readonly program: HirProgram;
  /** For every definition of `program`. */
  readonly origins: IndexVec<DefId, InstanceOrigin>;
}

/**
 * The monomorphic program of `program`, which has no `error` nodes. Problems that depend
 * on type arguments are reported to `diagnostics`; the result then has `error` nodes at
 * their places and no later stage may run.
 */
export function monomorphise(program: HirProgram, types: TypeInterner, diagnostics: Diagnostics): Monomorphic {
  return new Monomorphiser(program, types, diagnostics).run();
}

/** Keys have the id of the containing instance first. */
const NO_PARENT = -1;

class Monomorphiser implements InstanceHost {
  readonly query: TypeQuery;
  /** Issues one id per definition of the result, so it grows together with `defs`. */
  private readonly keys = new Interner<Words, DefId>(wordOps);
  /** Null for a function whose body is not built. */
  private readonly defs = new IndexVec<DefId, HirDef | null>();
  private readonly origins = new IndexVec<DefId, InstanceOrigin>();
  private readonly locals = new IndexVec<LocalId, HirLocal>();
  private exprCount = 0;
  /** Instances reached from the body under construction, in order. */
  private reached: Instance[] = [];
  /** Definitions whose instances do not end. None is instantiated again. */
  private readonly endless = new Set<DefId>();
  private readonly counts = new InstanceCounts();
  /** A definition has the most instances it may have, and another one was asked for. No instance is made after that. */
  private isFull = false;
  private readonly reported = new Set<ExprId>();

  constructor(
    readonly program: HirProgram,
    private readonly types: TypeInterner,
    private readonly diagnostics: Diagnostics,
  ) {
    this.query = new TypeQuery(types);
  }

  run(): Monomorphic {
    for (const { init } of this.program.modules) if (init !== null) this.root(init);
    for (const def of this.entryRoots()) this.root(def);
    return { program: this.finish(), origins: this.origins };
  }

  // Work list

  /** A generic export has no instance of its own: the host gives no type arguments. */
  private entryRoots(): DefId[] {
    const { entry, modules } = this.program;
    switch (entry.kind) {
      case "app":
        return [entry.component];
      case "headless":
        return [...modules.get(entry.module).exports.values()].filter((def) => !this.isGeneric(def));
      default:
        return unreachable(entry, "program entry");
    }
  }

  private root(def: DefId): void {
    const target = this.program.defs.get(def);
    if (target.kind !== "fn") {
      this.keep(def);
      return;
    }
    assert(target.typeParams.length === 0 && target.parent === null, `the root ${target.name} is neither generic nor nested`);
    this.instance(target, [], null, null);
    this.drain();
  }

  private drain(): void {
    const pending = this.takeReached();
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      this.defs.set(next.id, new InstanceCloner(this, next).copy());
      pending.push(...this.takeReached());
    }
  }

  /** The first one reached is last, where the work list continues. */
  private takeReached(): Instance[] {
    const reached = this.reached.reverse();
    this.reached = [];
    return reached;
  }

  // InstanceHost

  reach(def: DefId, typeArgs: readonly TyId[], from: Instance, span: Span): DefId | null {
    const target = this.program.defs.get(def);
    switch (target.kind) {
      case "externFn":
        return this.keep(def);
      case "fn":
        return this.instance(target, typeArgs, target.parent === null ? null : enclosing(from, target.parent), { from, span });
      case "global":
      case "externGlobal":
      case "typeParam":
        return bug(`${target.name} is a "${target.kind}", not a function`);
      default:
        return unreachable(target, "HIR definition");
    }
  }

  keep(def: DefId): DefId {
    const key = [NO_PARENT, def];
    const known = this.keys.lookup(key);
    if (known !== undefined) return known;
    const source = this.program.defs.get(def);
    if (source.kind === "fn" || source.kind === "typeParam") return bug(`${source.name} is a "${source.kind}", which has instances`);
    const id = this.define(key, { def, typeArgs: [] });
    this.defs.set(id, { ...source, id });
    return id;
  }

  addLocal(local: Omit<HirLocal, "id">): LocalId {
    return this.locals.pushWith((id) => ({ id, ...local }));
  }

  nextExpr(): ExprId {
    return idOf<ExprId>(this.exprCount++);
  }

  report(at: Instance, source: HirExpr, { code, span, message, help }: FormProblem): void {
    if (this.reported.has(source.id)) return;
    this.reported.add(source.id);
    const generic = nearestGeneric(at);
    const labels = generic?.reached == null ? [] : [{ span: generic.reached.span, message: `${generic.source.name} is used with ${this.argsText(generic)} here` }];
    this.diagnostics.error(code, span, message, { labels, ...(help === undefined ? {} : { help }) });
  }

  // Instances

  private instance(source: HirFnDef, typeArgs: readonly TyId[], parent: Instance | null, reached: Instance["reached"]): DefId | null {
    const key = [parent?.id ?? NO_PARENT, source.id, ...typeArgs];
    const known = this.keys.lookup(key);
    if (known !== undefined) return known;
    assert(typeArgs.length === source.typeParams.length, `${source.name} takes ${source.typeParams.length} type arguments, not ${typeArgs.length}`);

    const mapping = new Map(parent?.mapping);
    source.typeParams.forEach((param, i) => mapping.set(param, typeArgs[i] ?? bug("the lists have one length")));
    // A function outside every generic one has one instance, and its path needs no check.
    if (mapping.size > 0 && reached !== null && !this.isBounded(source, reached)) return null;
    if (reached !== null && !this.hasRoom(source, reached)) return null;

    const id = this.define(key, { def: source.id, typeArgs });
    this.reached.push({ id, source, typeArgs, parent, mapping, reached, locals: new Map() });
    return id;
  }

  private define(key: Words, origin: InstanceOrigin): DefId {
    const id = this.keys.intern(key);
    assert(this.defs.push(null) === id && this.origins.push(origin) === id, "a definition has one key");
    return id;
  }

  private isBounded(source: HirFnDef, reached: NonNullable<Instance["reached"]>): boolean {
    if (this.endless.has(source.id)) return false;
    const nested: Instance[] = [];
    for (let at: Instance | undefined = reached.from; at !== undefined; at = at.reached?.from) if (at.source.id === source.id) nested.push(at);
    if (nested.length < MAX_NESTING) return true;
    this.endless.add(source.id);
    const first = nested.reverse().flatMap((at) => nearestGeneric(at) ?? []).slice(0, 3);
    this.diagnostics.error("MT7040", reached.span, `each instance of \`${source.name}\` needs another one with new type arguments, without end`, {
      notes: [`the type arguments are ${first.map((at) => this.argsText(at)).join(", then ")}, and so on`],
      help: "pass the type parameters on unchanged where the function calls itself",
    });
    return false;
  }

  private hasRoom(source: HirFnDef, { from, span }: NonNullable<Instance["reached"]>): boolean {
    if (this.isFull) return false;
    if (this.counts.add(source.id)) return true;
    this.isFull = true;
    const chain: string[] = [];
    for (let at: Instance | undefined = from; at !== undefined; at = at.reached?.from) chain.unshift(at.source.name);
    const help = "every list of type arguments makes an instance of its own: call the function with fewer different ones";
    const { code, message, extra } = limitProblem(source.name, span, chain, help);
    this.diagnostics.error(code, span, message, extra);
    return false;
  }

  private argsText({ source, typeArgs }: Instance): string {
    return source.typeParams
      .map((param, i) => {
        const arg = typeArgs[i];
        return `\`${this.program.defs.get(param).name} = ${arg === undefined ? "?" : printTy(this.types, arg)}\``;
      })
      .join(", ");
  }

  private isGeneric(def: DefId): boolean {
    const target = this.program.defs.get(def);
    return target.kind === "fn" && target.typeParams.length > 0;
  }

  // Tables

  private finish(): HirProgram {
    const { dialect, modules, entry } = this.program;
    const defs = this.defs.map((def, id) => def ?? bug(`definition ${id} was reached and not built`));
    const copies = new IdMap<DefId, DefId[]>();
    for (const [id, { def }] of this.origins.entries()) copies.getOrInsert(def, () => []).push(id);
    return {
      dialect,
      modules: modules.map((module) => this.module(module, copies)),
      defs,
      locals: this.locals,
      exprCount: this.exprCount,
      entry: this.entry(entry, copies),
    };
  }

  private module(module: HirModule, copies: IdMap<DefId, DefId[]>): HirModule {
    const { id, file, name, kind, imports } = module;
    const exports = new Map<string, DefId>();
    for (const [exported, def] of module.exports) {
      // The name of a generic function stands for no single instance.
      const [copy] = this.isGeneric(def) ? [] : (copies.tryGet(def) ?? []);
      if (copy !== undefined) exports.set(exported, copy);
    }
    const items = module.items.flatMap((def) => copies.tryGet(def) ?? []);
    return { id, file, name, kind, items, init: module.init === null ? null : onlyCopy(copies, module.init), exports, imports };
  }

  private entry(entry: HirEntry, copies: IdMap<DefId, DefId[]>): HirEntry {
    const module: ModuleId = entry.module;
    switch (entry.kind) {
      case "app":
        return { kind: "app", module, component: onlyCopy(copies, entry.component) };
      case "headless":
        return { kind: "headless", module };
      default:
        return unreachable(entry, "program entry");
    }
  }
}

/** The one definition of a root. */
function onlyCopy(copies: IdMap<DefId, DefId[]>, def: DefId): DefId {
  const [copy, ...more] = copies.get(def);
  return copy === undefined || more.length > 0 ? bug(`the root ${def} has one instance`) : copy;
}

/** The instance itself or the innermost one around it that has type arguments. */
function nearestGeneric(instance: Instance): Instance | null {
  for (let at: Instance | null = instance; at !== null; at = at.parent) if (at.typeArgs.length > 0) return at;
  return null;
}

/**
 * A definition of the monomorphic program as its author would name it: the source name
 * with the type arguments, after the functions around it, as in `outer<i32>.first<string>`.
 * For people: two anonymous lambdas of one function have one name.
 */
export function instanceName({ program, origins }: Monomorphic, types: TypeInterner, id: DefId): string {
  const def = program.defs.get(id);
  const { typeArgs } = origins.get(id);
  const own = typeArgs.length === 0 ? def.name : `${def.name}<${typeArgs.map((arg) => printTy(types, arg)).join(", ")}>`;
  return def.kind === "fn" && def.parent !== null ? `${instanceName({ program, origins }, types, def.parent)}.${own}` : own;
}
