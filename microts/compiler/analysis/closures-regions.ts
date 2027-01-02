// The order of events for the variables of one function. An event of a variable is in the
// body of its owner or in a lambda that runs during an activation of the owner; the events
// of a static or inline lambda happen at the calls that run it.

import type { HirCallExpr, HirIntrinsicExpr, HirProgram } from "../hir/nodes.ts";
import { bug } from "../support/assert.ts";
import type { DefId, ExprId, LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { StaticValues } from "./closures-escape.ts";
import { ControlFlow, type Point } from "./closures-order.ts";
import type { ProgramUses } from "./closures-uses.ts";

/** A call that runs the body of a static or inline lambda before it returns. */
export interface Run {
  readonly call: HirCallExpr | HirIntrinsicExpr;
  readonly lambda: DefId;
  /** The lambda is written inside the call, so its statements are the ones a reader sees there. */
  readonly literal: boolean;
  /** The lambda is an argument: how often it runs, and what runs in between, is not known. */
  readonly repeated: boolean;
}

export type Runs = ReadonlyMap<DefId, readonly Run[]>;

/** The runs in the body of each function. */
export function collectRuns(program: HirProgram, uses: ProgramUses, statics: StaticValues): Runs {
  const runs = new Map<DefId, Run[]>();
  for (const { expr, fn, use } of uses.names) {
    if (use.kind !== "callee" && use.kind !== "arg" && use.kind !== "callback") continue;
    const target = statics.target(expr);
    if (target?.kind !== "lambda") continue;
    const { call } = use;
    const run: Run = { call, lambda: target.def, literal: isInside(program.defs.get(target.def).span, call.span), repeated: use.kind !== "callee" };
    const list = runs.get(fn);
    if (list === undefined) runs.set(fn, [run]);
    else list.push(run);
  }
  return runs;
}

function isInside(inner: Span, outer: Span): boolean {
  return inner.file === outer.file && outer.start <= inner.start && inner.end <= outer.end;
}

/** Something that happens to a variable. */
export interface VariableEvent {
  /** The function whose body contains it. */
  readonly fn: DefId;
  readonly span: Span;
  readonly at: { readonly kind: "expr"; readonly expr: ExprId } | { readonly kind: "init"; readonly local: LocalId };
}

export class ControlFlows {
  private readonly flows = new Map<DefId, ControlFlow>();

  constructor(private readonly program: HirProgram) {}

  of(fn: DefId): ControlFlow {
    let flow = this.flows.get(fn);
    if (flow === undefined) {
      const def = this.program.defs.get(fn);
      if (def.kind !== "fn") bug(`${def.name} has no body`);
      flow = new ControlFlow(def);
      this.flows.set(fn, flow);
    }
    return flow;
  }
}

/** The activations of one function: its body and the lambdas that run in it. */
export class Activation {
  private readonly bodies = new Map<DefId, ReadonlySet<DefId>>();
  /** The functions whose bodies run during the activation without passing through an escaping closure. */
  readonly functions: ReadonlySet<DefId>;

  constructor(
    readonly owner: DefId,
    private readonly runs: Runs,
    private readonly flows: ControlFlows,
  ) {
    this.functions = new Set([owner, ...this.runsOf(owner).flatMap((run) => [...this.bodiesOf(run.lambda)])]);
  }

  /** The lambda and every lambda that runs while it does. A run of the owner is another activation, with variables of its own. */
  bodiesOf(lambda: DefId): ReadonlySet<DefId> {
    const known = this.bodies.get(lambda);
    if (known !== undefined) return known;
    const bodies = new Set(lambda === this.owner ? [] : [lambda]);
    // The iteration visits the entries that are added while it runs.
    for (const fn of bodies) for (const run of this.runsOf(fn)) if (run.lambda !== this.owner) bodies.add(run.lambda);
    this.bodies.set(lambda, bodies);
    return bodies;
  }

  /** Whether `later` can happen after `earlier` for the same instance of a variable of the owner. */
  canFollow(later: VariableEvent, earlier: VariableEvent, variable: LocalId): boolean {
    return this.sitesAfter(later, earlier, variable).length > 0;
  }

  /**
   * Where the program text makes `later` happen after `earlier`: the event itself, or the call
   * of a function written elsewhere that contains it.
   */
  sitesAfter(later: VariableEvent, earlier: VariableEvent, variable: LocalId): readonly Span[] {
    const sites: Span[] = [];
    for (const fn of this.functions) {
      const first = this.occurrences(fn, earlier);
      const second = this.occurrences(fn, later);
      if (first.length === 0 || second.length === 0) continue;
      const from: Point[] = [];
      for (const { point } of first) if (point !== null) from.push(point);
      const reached = this.flows.of(fn).after(from, fn === this.owner ? variable : null);
      for (const b of second) {
        // An expression without a position in the body happens at an unknown time.
        const follows =
          b.point === null || from.length < first.length || reached.has(b.point) || first.some((a) => a.point === b.point && interleaved(a.run, b.run));
        if (follows) sites.push(...this.sitesOf(b.run, later));
      }
    }
    return sites;
  }

  /** Whether the event happens during the activation outside every escaping closure. */
  contains(event: VariableEvent): boolean {
    return this.functions.has(event.fn);
  }

  private sitesOf(run: Run | null, event: VariableEvent): readonly Span[] {
    if (run === null) return [event.span];
    if (!run.literal) return [run.call.span];
    const sites: Span[] = [];
    // A lambda that is called inside its own text is visited once.
    const literals = new Set([run.lambda]);
    for (const fn of literals) {
      if (fn === event.fn) sites.push(event.span);
      for (const inner of this.runsOf(fn)) {
        if (!this.bodiesOf(inner.lambda).has(event.fn)) continue;
        if (inner.literal) literals.add(inner.lambda);
        else sites.push(inner.call.span);
      }
    }
    return sites;
  }

  private runsOf(fn: DefId): readonly Run[] {
    return this.runs.get(fn) ?? [];
  }

  /** The points of a body at which the event happens: its own, and those of the calls that run it. */
  private occurrences(fn: DefId, event: VariableEvent): readonly Occurrence[] {
    const flow = this.flows.of(fn);
    const out: Occurrence[] = [];
    if (event.fn === fn) out.push({ point: event.at.kind === "expr" ? flow.ofExpr(event.at.expr) : flow.ofInit(event.at.local), run: null });
    for (const run of this.runsOf(fn)) if (this.bodiesOf(run.lambda).has(event.fn)) out.push({ point: flow.ofExpr(run.call.id), run });
    return out;
  }
}

interface Occurrence {
  readonly point: Point | null;
  /** The run the event happens in; null for an event of the body itself. */
  readonly run: Run | null;
}

/**
 * Two events at one point. In one run of a callee their order is the order in the body of
 * the lambda, which is examined on its own.
 */
function interleaved(a: Run | null, b: Run | null): boolean {
  return a !== null && b !== null && (a !== b || a.repeated);
}
