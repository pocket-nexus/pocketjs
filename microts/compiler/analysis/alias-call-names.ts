// The caller's names for what the summary of a callee names: its parameters, captured
// variables and result, and the positions relative to them.

import { bug, unreachable } from "../support/assert.ts";
import type { DefId, LocalId } from "../support/ids.ts";
import { type Index, isExact, type Term, UNKNOWN } from "./alias-index.ts";
import type { CallInfo, IndexExpr } from "./alias-ops.ts";
import { mapIndices, type Path, type Root, rootPath } from "./alias-paths.ts";
import { valueOf } from "./alias-resolve.ts";
import type { State } from "./alias-state.ts";
import type { Transfer } from "./alias-transfer.ts";

/** A slot of a callee, as the caller names it. */
export interface Place {
  readonly path: Path;
  readonly chain: readonly LocalId[];
  /** The argument or captured variable it comes from. */
  readonly temporary: LocalId | null;
}

export class Translation {
  private readonly params: ReadonlyMap<LocalId, number>;

  constructor(
    private readonly run: Transfer,
    private readonly state: State,
    private readonly call: CallInfo,
    target: DefId,
    private readonly lambda = call.lambdas.find(({ def }) => def === target) ?? null,
  ) {
    const def = run.context.program.defs.get(target);
    this.params = new Map(def.kind === "fn" ? def.params.map(({ local }, i) => [local, i]) : []);
  }

  /** Null when the path starts at something that holds no object here. */
  place(path: Path): Place | null {
    const root = this.root(path.root.kind === "old" ? path.root.of : path.root);
    if (root === null) return null;
    const moved = mapIndices(path, (index) => this.index(index));
    return { ...root, path: this.run.paths.extend(root.path, moved) };
  }

  private root(root: Root): Place | null {
    switch (root.kind) {
      case "local": {
        const index = this.params.get(root.local);
        if (index === undefined) return this.captured(root.local);
        const temporary = this.call.args[index] ?? null;
        return temporary === null ? null : this.held(temporary);
      }
      case "foreign":
        return this.isOwn(root.local) ? this.variable(root.local) : { path: rootPath(root), chain: [], temporary: null };
      case "ret":
        return { path: this.run.slotOf(this.call.result), chain: [], temporary: null };
      case "global":
      case "cell":
      case "opaque":
        return { path: rootPath(root), chain: [], temporary: null };
      case "old":
        return bug("a snapshot of a snapshot");
      default:
        return unreachable(root, "root");
    }
  }

  private captured(local: LocalId): Place | null {
    if (this.lambda !== null) return this.lambda.foreign ? { path: rootPath(this.run.paths.roots.ofLocal("foreign", local)), chain: [], temporary: null } : this.variable(local);
    const { env } = this.call;
    if (env === null) return null;
    const closure = this.held(env);
    return { ...closure, path: this.run.paths.step(closure.path, { kind: "capture", local }) };
  }

  /**
   * Whether the variable that a function argument captured is one of the caller: a lambda of
   * the call captures it, or the caller has it itself and there is one activation of its owner.
   */
  private isOwn(local: LocalId): boolean {
    const { context, fn } = this.run;
    const { owner } = context.program.locals.get(local);
    if (!context.isRecursive(owner) && (fn.body.owners.has(owner) || fn.outer.has(local))) return true;
    return this.call.lambdas.some(({ def, foreign }) => !foreign && this.run.context.closures.lambda(def).captures.some((capture) => capture.local === local));
  }

  /** A captured variable, which is a variable of the caller. */
  private variable(local: LocalId): Place {
    const passed = this.call.captures.find((capture) => capture.local === local);
    if (passed !== undefined) return this.held(passed.temp);
    return { path: this.run.slotOf(local), chain: [], temporary: null };
  }

  private held(temporary: LocalId): Place {
    const alias = this.state.aliases.get(temporary);
    return alias === undefined ? { path: this.run.slotOf(temporary), chain: [], temporary } : { path: alias.path, chain: alias.chain, temporary };
  }

  /** All terms hold: two that come to be relative to one base leave what both allow. */
  private index(index: Index): Index {
    const out = new Map<number, Term>();
    const add = (t: Term): void => {
      const own = out.get(t.base);
      const both = own === undefined ? t : { base: t.base, lo: Math.max(own.lo, t.lo), hi: Math.min(own.hi, t.hi) };
      // Nothing is left where the code of the callee that has the position does not run.
      if (both.lo <= both.hi) out.set(t.base, both);
    };
    for (const t of index) {
      // A base from 0 on is the id of an integer variable.
      const local = t.base as LocalId;
      const position = this.params.get(local);
      if (position !== undefined) {
        for (const value of this.argument(this.call.indices[position] ?? null)) add({ base: value.base, lo: value.lo + t.lo, hi: value.hi + t.hi });
      } else if (t.base < 0 || this.isSharedVariable(local)) add(t);
    }
    return [...out.values()].sort((a, b) => a.base - b.base);
  }

  /** What is known of the position an argument gives. The temporary that holds it is not used after the call. */
  private argument(argument: IndexExpr | null): Index {
    if (argument === null) return UNKNOWN;
    const value = valueOf(this.state, argument);
    const isOwn = (base: number): boolean => argument.kind === "affine" && argument.base === base && this.run.paths.isTemporary(argument.base);
    return value.some((t) => !isOwn(t.base) && isExact(t)) ? value.filter((t) => !isOwn(t.base)) : value;
  }

  /**
   * Whether an integer variable the callee names is one variable for the caller. A captured
   * variable is a constant for one function value and not for all values of the lambda: two
   * stored functions have two of them. A static lambda has the variable of the activation that
   * made it. That is the caller, or a function around the call, of which there is one
   * activation unless it is recursive.
   */
  private isSharedVariable(local: LocalId): boolean {
    const { context } = this.run;
    const users = this.call.lambdas.filter(({ def }) => context.closures.lambda(def).captures.some((capture) => capture.local === local));
    return users.length > 0 && users.every(({ foreign }) => !foreign || !context.isRecursive(context.program.locals.get(local).owner));
  }
}
