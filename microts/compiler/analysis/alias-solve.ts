// The fixpoint over the program: summaries over the call graph, and the decisions that a
// failed attempt adds. Every local starts as a binding alias of its initialiser and every
// function as a place function; a round that refutes one of these repeats the analysis
// without it. Decisions are never taken back, so the number of rounds is finite.

import type { HirExpr, HirFnDef, HirProgram } from "../hir/nodes.ts";
import { walkProgram } from "../hir/visit.ts";
import { bug } from "../support/assert.ts";
import { fromAdjacency, stronglyConnectedComponents } from "../support/graph.ts";
import type { DefId, LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { TypeInterner } from "../types/interner.ts";
import { buildBody } from "./alias-build.ts";
import { type Demotion, judge, type Verdict } from "./alias-check.ts";
import type { Context, FnInfo } from "./alias-context.ts";
import { type FnResult, runFunction } from "./alias-flow.ts";
import { liveness } from "./alias-liveness.ts";
import { PathSpace, type Root, samePath } from "./alias-paths.ts";
import type { Dup } from "./alias-state.ts";
import { addDemand, addWrite, type Demand, EMPTY_SUMMARY, type Exports, exportPath, exportState, exportWrite, sameSummary, type Summary, type SummaryWrite, widenSummary } from "./alias-summary.ts";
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
}

export function solve(program: HirProgram, types: TypeInterner, closures: ClosureFacts): Solution {
  return new Solver(program, types, closures).run();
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
  private readonly summaries = new Map<DefId, Summary>();
  private readonly solved = new Map<DefId, Solved>();
  /** The functions a new decision is about. Another one is analysed again when a summary it uses changes. */
  private outdated = new Set<DefId>();
  /** The module-level slots and cells each function can name, itself or in what it calls. */
  private readonly shared = new Map<DefId, ReadonlySet<Root>>();
  /** The pairs of module-level slots that exist between two calls of the host. */
  private readonly lasting: Dup[] = [];

  constructor(
    private readonly program: HirProgram,
    types: TypeInterner,
    private readonly closures: ClosureFacts,
  ) {
    this.paths = new PathSpace(program, types);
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
    };
  }

  run(): Solution {
    this.collectAssignments();
    for (const def of this.program.defs) if (def.kind === "fn" && !this.isInline(def)) this.fns.set(def.id, this.info(def));
    const order = this.calleesFirst();
    for (const group of order) this.collectShared(group);
    const entered = this.enteredByHost();
    for (const id of this.fns.keys()) this.outdated.add(id);
    while (this.outdated.size > 0) this.round(order, entered);
    const functions = [...this.fns.keys()].map((id) => this.solved.get(id) ?? bug("a function was not analysed"));
    return { context: this.context, functions, demotions: this.demotions, assignments: this.assignments };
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

  private isInline(def: HirFnDef): boolean {
    return (def.role === "lambda" || def.role === "thunk") && this.closures.lambda(def.id).kind === "inline";
  }

  private info(def: HirFnDef): FnInfo {
    const body = buildBody(this.program, this.paths, this.closures, def);
    const params = def.params.map(({ local }) => local);
    const captured = def.role === "lambda" || def.role === "thunk" ? this.closures.lambda(def.id).captures.filter(({ storage }) => storage !== "cell").map(({ local }) => local) : [];
    const callees = new Set<DefId>();
    for (const { ops } of body.blocks) for (const op of ops) if (op.kind === "call") for (const target of op.call.targets) callees.add(target);
    for (const callee of callees) this.called.add(callee);
    return { def, body, callees: [...callees], live: liveness(body), outer: new Set([...params, ...captured]), detached: new Set(params.filter((local) => this.assignments.has(local))) };
  }

  /** The functions in an order in which callees come first, in groups that call each other. */
  private calleesFirst(): readonly (readonly FnInfo[])[] {
    const fns = [...this.fns.values()];
    const numbers = new Map(fns.map(({ def }, i) => [def.id, i]));
    const graph = fromAdjacency(fns.map(({ callees }) => callees.flatMap((callee) => numbers.get(callee) ?? [])));
    return stronglyConnectedComponents(graph).map(({ nodes }) => nodes.map((i) => fns[i] ?? bug("a component has an unknown node")));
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
    const known = this.lasting.length;
    for (const id of entered) this.addLasting(this.solved.get(id)?.result ?? null);
    const added = this.lasting.slice(known);
    for (const id of entered) if (this.fns.has(id) && added.some((dup) => this.concerns(id, dup))) this.outdated.add(id);
  }

  /** Functions that call each other, from no knowledge to a fixpoint. Gives those whose summary is another one than before. */
  private analyseGroup(group: readonly FnInfo[], entered: ReadonlySet<DefId>): readonly DefId[] {
    const last = new Map(group.map(({ def }) => [def.id, this.summaries.get(def.id)]));
    for (const { def } of group) this.summaries.delete(def.id);
    const isRecursive = group.length > 1 || group.some(({ def, callees }) => callees.includes(def.id));
    let isStable = false;
    while (!isStable) {
      isStable = true;
      for (const fn of group) {
        const solved = this.analyse(fn, entered.has(fn.def.id));
        this.solved.set(fn.def.id, solved);
        const before = this.summaries.get(fn.def.id);
        const found = this.summarise(solved);
        const next = before === undefined ? found : widenSummary(before, found);
        this.summaries.set(fn.def.id, next);
        if (isRecursive && (before === undefined || !sameSummary(before, next))) isStable = false;
      }
    }
    return [...last].flatMap(([id, before]) => (before !== undefined && sameSummary(before, this.summaries.get(id) ?? EMPTY_SUMMARY) ? [] : [id]));
  }

  private analyse(fn: FnInfo, isEntered: boolean): Solved {
    const result = runFunction(this.context, fn, isEntered ? this.lasting.filter((dup) => this.concerns(fn.def.id, dup)) : []);
    return { fn, result, verdict: judge(fn, result.sink, isEntered) };
  }

  private addLasting(result: FnResult | null): void {
    const lasts = ({ kind }: Root): boolean => kind === "global" || kind === "cell" || kind === "opaque";
    for (const { a, b, cause } of result?.exit?.dups ?? []) {
      if (!lasts(a.root) || !lasts(b.root)) continue;
      const dup: Dup = { a: exportPath(a, NOTHING), b: exportPath(b, NOTHING), cause, when: null };
      if (this.lasting.some((other) => samePath(other.a, dup.a) && samePath(other.b, dup.b))) continue;
      this.lasting.push(dup);
    }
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
      addWrite(writes, exportWrite({ path, effect, scalar, span: call?.inside ?? span }, moved, exports));
    }
    const demands: Demand[] = [];
    for (const demand of verdict.demands) if (exports.isVisible(demand.path.root)) addDemand(demands, { ...demand, path: exportPath(demand.path, exports) });
    const { returned } = result;
    const state = result.exit === null ? { dups: [], replaced: [] } : exportState(result.exit, exports);
    return { ...state, writes, demands, filled, returned: returned.kind === "place" ? { ...returned, path: exportPath(returned.path, exports) } : returned };
  }

  private exportsOf({ def, outer, detached }: FnInfo): Exports {
    const isVisible = (root: Root): boolean => (root.kind === "old" ? root.of.kind !== "old" : root.kind === "local" ? outer.has(root.local) && !detached.has(root.local) : root.kind !== "ret" || root.def === def.id);
    return { isVisible, isConstant: (local) => outer.has(local) && !this.assigned.has(local) };
  }
}

const NOTHING: Exports = { isVisible: () => true, isConstant: () => false };
