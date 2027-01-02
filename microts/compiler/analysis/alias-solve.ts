// The fixpoint over the program: summaries over the call graph, and the decisions that a
// failed attempt adds. Every local starts as a binding alias of its initialiser and every
// function as a place function; a round that refutes one of these repeats the analysis
// without it. Decisions are never taken back, so the number of rounds is finite.

import type { HirDef, HirExpr, HirFnDef, HirProgram } from "../hir/nodes.ts";
import { walkFn, walkProgram } from "../hir/visit.ts";
import { bug } from "../support/assert.ts";
import { fromAdjacency, stronglyConnectedComponents } from "../support/graph.ts";
import type { DefId, LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { TypeInterner } from "../types/interner.ts";
import { isInteger } from "../types/ty.ts";
import { buildBody } from "./alias-build.ts";
import { type Demotion, judge, type Verdict } from "./alias-check.ts";
import { isValueArgument } from "./alias-calls.ts";
import type { Context, FnInfo, WriteRecord } from "./alias-context.ts";
import { type FnResult, pairsAfterRun, postorder, runFunction } from "./alias-flow.ts";
import { liveness } from "./alias-liveness.ts";
import { findModuleNames, type ModuleName, type RefusedName, runsAfter } from "./alias-modules.ts";
import { PathSpace } from "./alias-path-space.ts";
import type { Path, Root } from "./alias-paths.ts";
import { resolve } from "./alias-resolve.ts";
import { type Dup, limited, MANY, shortest, WidenedPairs } from "./alias-pairs.ts";
import { State } from "./alias-state.ts";
import { addDemand, type Demand, demandsOf, EMPTY_SUMMARY, type Exports, exportAccess, exportPath, exportState, readsOf, sameSummary, type Summary, type SummaryWrite, widenSummary, writesOf } from "./alias-summary.ts";
import { endsPlace } from "./alias-transfer.ts";
import type { ClosureFacts } from "./closure-facts.ts";

interface Solved {
  readonly fn: FnInfo;
  readonly result: FnResult;
  readonly verdict: Verdict;
}

export interface Solution {
  readonly context: Context;
  readonly functions: readonly Solved[];
  /** Why a local that could have been a binding alias is none. */
  readonly demotions: ReadonlyMap<LocalId, Demotion>;
  /** The first assignment of each parameter that is assigned other than by `??=`. */
  readonly assignments: ReadonlyMap<LocalId, Span>;
  /** The module-level constants that stand for the place of their initialiser. */
  readonly moduleNames: ReadonlyMap<DefId, ModuleName>;
  /** Those that hold a value although their initialiser is a place. */
  readonly refusedNames: readonly RefusedName[];
}

export function solve(program: HirProgram, types: TypeInterner, closures: ClosureFacts): Solution {
  const refused = new Map<DefId, RefusedName>();
  while (true) {
    const solution = new Solver(program, types, closures, refused).run();
    const before = refused.size;
    for (const name of solution.moduleNames.values()) {
      const write = refutation(solution, name);
      if (write !== null) refused.set(name.def, { name, write });
    }
    if (refused.size === before) return { ...solution, refusedNames: [...refused.values()] };
  }
}

/** A write after which the place of a module-level constant holds another object, or none. */
function refutation({ context, functions }: Omit<Solution, "refusedNames">, name: ModuleName): WriteRecord | null {
  const { paths, program } = context;
  const { path } = resolve(paths, new State(paths), { root: paths.roots.global(name.def), steps: [], lifted: false, conversion: "none", exprs: [] });
  for (const { fn, result } of functions) {
    for (const write of result.sink.writes) {
      // The path of a demand is a second name, whose storage the callee does not write.
      if (write.scalar || write.call?.demand != null || !endsPlace(write.path, write.effect, write.change, path)) continue;
      if (runsAfter(program, name, fn.def.id, write.span)) return write;
    }
  }
  return null;
}

class Solver {
  private readonly paths: PathSpace;
  private readonly context: Context;
  private readonly fns = new Map<DefId, FnInfo>();
  private readonly assigned = new Set<LocalId>();
  private readonly assignments = new Map<LocalId, Span>();
  private readonly demotions = new Map<LocalId, Demotion>();
  private readonly pinned = new Set<DefId>();
  private readonly called = new Set<DefId>();
  /** The functions whose code, or the code of a lambda inside them, relies on a flow narrowing. */
  private readonly narrowing = new Set<DefId>();
  private readonly summaries = new Map<DefId, Summary>();
  private readonly solved = new Map<DefId, Solved>();
  /** The functions a new decision is about. Another one is analysed again when a summary it uses changes. */
  private outdated = new Set<DefId>();
  /** The module-level slots and cells each function can name, itself or in what it calls. */
  private readonly shared = new Map<DefId, ReadonlySet<Root>>();
  /** The pairs of module-level slots that exist between two calls of the host, as far as they are known. */
  private lasting = new WidenedPairs();
  /** They were more than `MANY` and have given up what tells them apart. */
  private isLastingLimited = false;
  /** The functions that lie on a cycle of calls. */
  private readonly recursive = new Set<DefId>();
  private readonly moduleNames: ReadonlyMap<DefId, ModuleName>;

  constructor(
    private readonly program: HirProgram,
    types: TypeInterner,
    private readonly closures: ClosureFacts,
    refused: ReadonlyMap<DefId, RefusedName>,
  ) {
    this.paths = new PathSpace(program, types);
    this.moduleNames = findModuleNames(program, this.paths, closures, refused);
    this.context = {
      program,
      types,
      paths: this.paths,
      closures,
      summary: (def) => (this.fns.has(def) ? (this.summaries.get(def) ?? EMPTY_SUMMARY) : null),
      isAlias: (local) => !this.assigned.has(local) && !this.demotions.has(local),
      isPinned: (def) => this.pinned.has(def),
      isCalled: (def) => this.called.has(def),
      isAssigned: (local) => this.assigned.has(local),
      isRecursive: (def) => this.recursive.has(def),
      isPosition: (local) => {
        const ty = types.get(this.paths.localType(local));
        return isInteger(ty) || ty.kind === "enum";
      },
    };
  }

  run(): Omit<Solution, "refusedNames"> {
    this.collectAssignments();
    this.collectNarrowings();
    for (const def of this.program.defs) if (def.kind === "fn" && !this.isInline(def)) this.fns.set(def.id, this.info(def));
    const order = this.calleesFirst();
    for (const group of order) this.collectShared(group);
    const entered = this.enteredByHost();
    for (const id of this.fns.keys()) this.outdated.add(id);
    while (this.outdated.size > 0) this.round(order, entered);
    const functions = [...this.fns.keys()].map((id) => this.solved.get(id) ?? bug("a function was not analysed"));
    return { context: this.context, functions, demotions: this.demotions, assignments: this.assignments, moduleNames: this.moduleNames };
  }

  private collectAssignments(): void {
    walkProgram(this.program, {
      enterExpr: (expr: HirExpr) => {
        if (expr.kind !== "assign") return;
        let { place } = expr;
        while (place.kind === "narrow") place = place.value;
        if (place.kind !== "local") return;
        this.assigned.add(place.local);
        if (expr.op === "coalesce") return;
        const before = this.assignments.get(place.local);
        if (before === undefined || expr.span.start < before.start) this.assignments.set(place.local, expr.span);
      },
    });
  }

  private collectNarrowings(): void {
    const { defs } = this.program;
    for (const def of defs) {
      if (def.kind !== "fn") continue;
      let isFound = false;
      walkFn(def, { enterExpr: (expr) => void (expr.kind === "narrow" && expr.proof !== "assert" && (isFound = true)) });
      for (let at: HirDef | null = isFound ? def : null; at?.kind === "fn"; at = at.parent === null ? null : defs.get(at.parent)) this.narrowing.add(at.id);
    }
  }

  private isInline(def: HirFnDef): boolean {
    return (def.role === "lambda" || def.role === "thunk") && this.closures.lambda(def.id).kind === "inline";
  }

  private info(def: HirFnDef): FnInfo {
    const body = buildBody(this.program, this.paths, this.closures, def, this.context.isAssigned, this.narrowing.has(def.id), this.moduleNames);
    const params = def.params.map(({ local }) => local);
    const captured = def.role === "lambda" || def.role === "thunk" ? this.closures.lambda(def.id).captures.filter(({ storage }) => storage !== "cell").map(({ local }) => local) : [];
    const callees = new Set<DefId>();
    for (const { ops } of body.blocks) for (const op of ops) if (op.kind === "call") for (const target of op.call.targets) callees.add(target);
    for (const callee of callees) this.called.add(callee);
    const args = new Map(body.blocks.flatMap(({ ops }) => ops.flatMap((op) => (op.kind === "arg" ? [[op.local, op] as const] : []))));
    const held = new Set(body.blocks.flatMap(({ ops }) => ops.flatMap((op) => (op.kind === "hold" ? [op.local] : []))));
    return { def, body, args, held, callees: [...callees], live: liveness(body), outer: new Set([...params, ...captured]), detached: new Set(params.filter((local) => this.assignments.has(local))) };
  }

  /** The functions in an order in which callees come first, in groups that call each other. */
  private calleesFirst(): readonly (readonly FnInfo[])[] {
    const fns = [...this.fns.values()];
    const numbers = new Map(fns.map(({ def }, i) => [def.id, i]));
    const calls = fns.map(({ callees }) => callees.flatMap((callee) => numbers.get(callee) ?? []));
    return stronglyConnectedComponents(fromAdjacency(calls)).map(({ nodes, cyclic }) => {
      const inside = new Set(nodes);
      const order = postorder(nodes[0] ?? bug("a component has no node"), (i) => calls[i]?.filter((callee) => inside.has(callee)) ?? []);
      const group = order.map((i) => fns[i] ?? bug("a component has an unknown node"));
      if (cyclic) for (const { body } of group) for (const owner of body.owners) this.recursive.add(owner);
      return group;
    });
  }

  private collectShared(group: readonly FnInfo[]): void {
    const all = new Set<Root>();
    for (const { body, callees } of group) {
      for (const root of body.shared) all.add(root);
      for (const callee of callees) for (const root of this.shared.get(callee) ?? []) all.add(root);
    }
    for (const { def } of group) this.shared.set(def.id, all);
  }

  /** Whether code that runs in a call of the function can read or write one side of the pair. */
  private concerns(fn: DefId, { a, b }: Dup): boolean {
    const shared = this.shared.get(fn);
    return shared !== undefined && (shared.has(a.root) || shared.has(b.root));
  }

  /** The functions code outside the program calls, at any time and in any order. */
  private enteredByHost(): ReadonlySet<DefId> {
    const out = new Set<DefId>();
    for (const { init } of this.program.modules) if (init !== null) out.add(init);
    for (const def of this.program.modules.get(this.program.entry.module).exports.values()) out.add(def);
    if (this.program.entry.kind === "app") {
      out.add(this.program.entry.component);
      // What a view or an effect keeps runs when the host says so.
      for (const { def, kind } of this.closures.lambdas) if (kind === "escaping") out.add(def);
    }
    return out;
  }

  /** Analyses what is outdated, callees first, and then collects the decisions this refutes. */
  private round(order: readonly (readonly FnInfo[])[], entered: ReadonlySet<DefId>): void {
    const changed = new Set<DefId>();
    for (const group of order) {
      if (!group.some(({ def, callees }) => this.outdated.has(def.id) || callees.some((callee) => changed.has(callee)))) continue;
      for (const id of this.analyseGroup(group, entered)) changed.add(id);
    }
    this.outdated = new Set();
    for (const [id, { result, verdict }] of this.solved) {
      for (const demotion of verdict.demotions) {
        if (this.demotions.has(demotion.local)) continue;
        this.demotions.set(demotion.local, demotion);
        this.outdated.add(id);
      }
      if (result.needsPin && !this.pinned.has(id)) {
        this.pinned.add(id);
        this.outdated.add(id);
      }
    }
    if (this.outdated.size > 0) return this.forgetLasting(entered);
    const added = this.followLasting(this.addLasting([...entered].flatMap((id) => this.solved.get(id)?.result.exit?.dups ?? [])), entered);
    for (const id of entered) if (this.fns.has(id) && added.some((dup) => this.concerns(id, dup))) this.outdated.add(id);
  }

  /**
   * A new decision changes what a function leaves, so the pairs between two calls of the host
   * are found again: a pair of a refuted attempt is in no execution.
   */
  private forgetLasting(entered: ReadonlySet<DefId>): void {
    for (const id of entered) if (this.fns.has(id) && this.lasting.pairs.some((dup) => this.concerns(id, dup))) this.outdated.add(id);
    this.lasting = new WidenedPairs();
    this.isLastingLimited = false;
  }

  /**
   * Functions that call each other, from no knowledge to a fixpoint: each one is analysed until
   * the summaries it uses stay as they are. Gives those whose summary is another one than before.
   */
  private analyseGroup(group: readonly FnInfo[], entered: ReadonlySet<DefId>): readonly DefId[] {
    const last = new Map(group.map(({ def }) => [def.id, this.summaries.get(def.id)]));
    for (const { def } of group) this.summaries.delete(def.id);
    const callers = new Map(group.map(({ def }) => [def.id, group.filter(({ callees }) => callees.includes(def.id))]));
    const waiting = new Set(group);
    while (waiting.size > 0) {
      // In the order of the group, in which a callee comes before its caller where there is no cycle.
      for (const fn of group) {
        if (!waiting.delete(fn)) continue;
        const solved = this.analyse(fn, entered.has(fn.def.id));
        this.solved.set(fn.def.id, solved);
        const before = this.summaries.get(fn.def.id);
        const found = this.summarise(solved);
        const next = before === undefined ? found : widenSummary(before, found, this.paths);
        this.summaries.set(fn.def.id, next);
        if (before === undefined || !sameSummary(before, next)) for (const caller of callers.get(fn.def.id) ?? []) waiting.add(caller);
      }
    }
    return [...last].flatMap(([id, before]) => (before !== undefined && sameSummary(before, this.summaries.get(id) ?? EMPTY_SUMMARY) ? [] : [id]));
  }

  private analyse(fn: FnInfo, isEntered: boolean): Solved {
    const result = runFunction(this.context, fn, isEntered ? this.lasting.pairs.filter((dup) => this.concerns(fn.def.id, dup)) : []);
    const isLent = (local: LocalId): boolean => {
      const op = fn.args.get(local);
      return op !== undefined && isValueArgument(this.context, op);
    };
    return { fn, result, verdict: judge(fn, result.sink, isEntered, isLent) };
  }

  /**
   * The calls of the host form a loop over the functions it can call: the pairs at the end of
   * one call are there at the start of the next. Gives the pairs that say more than before.
   * Their number has the limit that holds inside a function.
   */
  private addLasting(ends: readonly Dup[]): readonly Dup[] {
    const lasts = ({ kind }: Root): boolean => kind === "global" || kind === "cell" || kind === "opaque";
    const added = ends.flatMap(({ a, b, cause }) => {
      if (!lasts(a.root) || !lasts(b.root)) return [];
      const dup: Dup = { a: exportPath(a, NOTHING), b: exportPath(b, NOTHING), cause, when: null };
      return this.lasting.add(this.isLastingLimited ? shortest(dup, this.paths) : dup) ?? [];
    });
    if (this.isLastingLimited || this.lasting.pairs.length <= MANY) return added;
    this.isLastingLimited = true;
    this.lasting = new WidenedPairs(limited(this.lasting.pairs, this.paths));
    return this.lasting.pairs;
  }

  /**
   * Finds what becomes of the new pairs in further calls of the host. An object that moves one
   * array on in each call reaches the last of n arrays after n calls, and n analyses with all
   * pairs would take time that grows with the fourth power of n. What a call makes of a pair
   * hardly depends on the other pairs, so each call is analysed with those of the one before.
   * Nothing rests on that: the round that follows has all pairs, and goes on when it finds more.
   */
  private followLasting(first: readonly Dup[], entered: ReadonlySet<DefId>): readonly Dup[] {
    const all = [...first];
    for (let added = first; added.length > 0; all.push(...added)) {
      const ends = [...entered].flatMap((id) => {
        const fn = this.fns.get(id);
        const own = added.filter((dup) => this.concerns(id, dup));
        return fn === undefined || own.length === 0 ? [] : pairsAfterRun(this.context, fn, own);
      });
      added = this.addLasting(ends);
    }
    return all;
  }

  private summarise({ fn, result, verdict }: Solved): Summary {
    const exports = this.exportsOf(fn);
    const moved = result.sink.writes.filter(({ effect }) => effect === "move").map(({ path }) => path);
    const writes: SummaryWrite[] = [];
    const filled: LocalId[] = [];
    for (const { path, effect, scalar, span, call } of result.sink.writes) {
      if (call?.demand != null || !exports.isVisible(path.root) || path.root.kind === "ret") continue;
      // The variable of a parameter belongs to the function; that of a capture does not.
      if (path.root.kind === "local" && path.steps.length === 0 && effect === "slot" && fn.def.params.some(({ local }) => path.root.kind === "local" && local === path.root.local)) {
        if (!filled.includes(path.root.local)) filled.push(path.root.local);
        continue;
      }
      writes.push({ path: exportAccess(path, moved, exports), effect, scalar, span: call?.inside ?? span });
    }
    // A parameter that is assigned has the object of the caller before that.
    const isRead = (root: Root): boolean => root.kind !== "ret" && root.kind !== "old" && (root.kind !== "local" || fn.outer.has(root.local));
    const used = (kind: "read" | "pass"): readonly Path[] => readsOf(result.sink.log.used(kind).flatMap((path) => (isRead(path.root) ? [exportAccess(path, moved, exports)] : [])), this.paths);
    const demands: Demand[] = [];
    for (const demand of verdict.demands) if (exports.isVisible(demand.path.root)) addDemand(demands, { ...demand, path: exportPath(demand.path, exports) });
    const { returned } = result;
    const end = result.exit?.clone() ?? null;
    end?.limitPairs();
    const state = end === null ? { dups: [], replaced: [] } : exportState(end, exports);
    return { ...state, writes: writesOf(writes, this.paths), reads: used("read"), passed: used("pass"), demands: demandsOf(demands, this.paths), filled, returned: returned.kind === "place" ? { ...returned, path: exportPath(returned.path, exports) } : returned };
  }

  private exportsOf({ def, outer, detached }: FnInfo): Exports {
    const isVisible = (root: Root): boolean => (root.kind === "old" ? root.of.kind !== "old" : root.kind === "local" ? outer.has(root.local) && !detached.has(root.local) : root.kind !== "ret" || root.def === def.id);
    return { isVisible, isConstant: (local) => outer.has(local) && !this.assigned.has(local) };
  }
}

const NOTHING: Exports = { isVisible: () => true, isConstant: () => false };
