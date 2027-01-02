// The closure analysis: free variables, the kind of every lambda, the storage of captures
// and the closure classes. `closure-facts.ts` defines the results; the steps are:
//
//   uses      where functions and variables are named                  closures-uses.ts
//   statics   which function values have no run-time value             closures-names.ts, closures-escape.ts
//   captures  what an escaping lambda does to the variables it uses    closures-captures.ts (with -regions, -order)
//   flows     which locations hold values of one class                 closures-flow.ts (with -intrinsics, -slots)

import type { HirProgram } from "../hir/nodes.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { Diagnostics } from "../support/diag.ts";
import { type ClosureId, type DefId, type ExprId, IndexVec, type LocalId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import type {
  CallbackCallee,
  Callee,
  ClassMember,
  ClassStep,
  ClassTree,
  ClosureClass,
  ClosureFacts,
  ClosureLocation,
  LambdaFacts,
  StaticParamFacts,
  StaticTarget,
} from "./closure-facts.ts";
import { type CaptureResult, resolveCaptures } from "./closures-captures.ts";
import { findStaticValues, type StaticValues } from "./closures-escape.ts";
import { collectFlows, type FlowCallee, type ProgramFlows } from "./closures-flow.ts";
import { namesRunning, StaticNames } from "./closures-names.ts";
import type { SlotId, Slot, Typed } from "./closures-slots.ts";
import { collectUses } from "./closures-uses.ts";

/**
 * Analyses a monomorphic program. MT7010 is reported to `diags`; the facts are complete
 * also then, with the storage "rejected" for the variables concerned. Types of optional
 * properties may be added to `types`.
 */
export function analyzeClosures(program: HirProgram, types: TypeInterner, diags: Diagnostics): ClosureFacts {
  const uses = collectUses(program);
  const names = new StaticNames(program, types, uses);
  const statics = findStaticValues(program, uses, names);
  const captures = resolveCaptures(program, uses, statics, diags);
  const flows = collectFlows(program, types, uses, names, statics);
  const running = new Set(uses.names.filter((site) => namesRunning(program, site)).map((site) => site.expr.id));
  return new Facts(program, names, statics, captures, flows, running);
}

const NONE: ClassTree = { kind: "none" };

class Facts implements ClosureFacts {
  readonly lambdas: readonly LambdaFacts[];
  readonly promoted: readonly LocalId[];
  readonly classes = new IndexVec<ClosureId, ClosureClass>();
  private readonly byDef: ReadonlyMap<DefId, LambdaFacts>;
  private readonly cells: ReadonlySet<LocalId>;
  /** The class of each set of function slots, by the root of the set. */
  private readonly classOfRoot = new Map<SlotId, ClosureId>();

  constructor(
    private readonly program: HirProgram,
    private readonly names: StaticNames,
    private readonly statics: StaticValues,
    captures: CaptureResult,
    private readonly flows: ProgramFlows,
    private readonly running: ReadonlySet<ExprId>,
  ) {
    this.lambdas = captures.lambdas;
    this.promoted = captures.promoted;
    this.byDef = new Map(this.lambdas.map((lambda) => [lambda.def, lambda]));
    this.cells = new Set(this.promoted);
    this.numberClasses();
  }

  lambda(def: DefId): LambdaFacts {
    return this.byDef.get(def) ?? bug(`definition ${def} is not a lambda`);
  }

  staticParam(local: LocalId): StaticParamFacts | null {
    const bindings = this.statics.params.get(local);
    return bindings === undefined ? null : { param: local, bindings, dynamic: this.flows.dynamic.has(local) };
  }

  staticLocal(local: LocalId): StaticTarget | null {
    return this.statics.binding(this.names.ofLocal(local));
  }

  staticGlobal(def: DefId): StaticTarget | null {
    return this.statics.binding(this.names.ofDef(def));
  }

  isPromoted(local: LocalId): boolean {
    return this.cells.has(local);
  }

  classesAt(location: ClosureLocation): ClassTree {
    return this.tree(this.typedAt(location)?.slot ?? null);
  }

  classAt(location: ClosureLocation, path: readonly ClassStep[] = []): ClosureId | null {
    let at = this.classesAt(location);
    for (const step of path) at = this.step(at, step);
    return at.kind === "fn" ? at.class : null;
  }

  callee(call: ExprId): Callee {
    const callee = this.named(this.flows.callees.get(call) ?? bug(`expression ${call} is not a call`));
    return callee.kind === "inline" ? bug("the callee of a call is an inline lambda") : callee;
  }

  callback(intrinsic: ExprId, index: number): CallbackCallee {
    return this.named(this.flows.callbacks.get(intrinsic)?.get(index) ?? bug(`argument ${index} of expression ${intrinsic} is not a callback`));
  }

  targets(callee: CallbackCallee): readonly DefId[] {
    switch (callee.kind) {
      case "direct":
      case "inline":
        return [callee.def];
      case "class":
        return this.membersOf(callee.class);
      case "param": {
        const facts = this.staticParam(callee.param);
        const values = facts === null || facts.dynamic ? this.membersOf(callee.class) : [];
        return [...new Set([...(facts?.bindings ?? []), ...values])].sort((a, b) => a - b);
      }
      default:
        return unreachable(callee, "callee");
    }
  }

  argBinding(call: ExprId, index: number): StaticTarget | null {
    return this.flows.bound.get(call)?.get(index) ?? null;
  }

  isRunningClosure(lambda: ExprId): boolean {
    return this.running.has(lambda);
  }

  private membersOf(id: ClosureId): readonly DefId[] {
    return this.classes.get(id).members.map((member) => member.def);
  }

  private typedAt(location: ClosureLocation): Typed | null {
    const { flows } = this;
    switch (location.kind) {
      case "local":
        return flows.locals.get(location.local) ?? null;
      case "result":
        return flows.results.get(location.fn) ?? null;
      case "externParam":
        return flows.externParams.get(location.fn)?.[location.index] ?? null;
      case "global":
        return flows.globals.get(location.def) ?? null;
      case "field":
        return flows.slots.field(location.shape, location.name) ?? bug(`no location holds an object with the property ${location.name} of shape ${location.shape}`);
      case "expr":
        return flows.exprs.get(location.expr) ?? null;
      default:
        return unreachable(location, "location");
    }
  }

  private step(at: ClassTree, step: ClassStep): ClassTree {
    switch (step.kind) {
      case "inner":
        return at.kind === "inner" ? at.inner : NONE;
      case "elem":
        // A tuple whose elements have one type is a fixed array.
        return at.kind === "tuple" ? (at.elems[step.index] ?? NONE) : at.kind === "inner" ? at.inner : NONE;
      case "field":
        return this.classesAt(step);
      case "param":
        return at.kind === "fn" ? (this.classes.get(at.class).params[step.index] ?? NONE) : NONE;
      case "result":
        return at.kind === "fn" ? this.classes.get(at.class).result : NONE;
      default:
        return unreachable(step, "step");
    }
  }

  // Classes

  /** Classes are numbered by their first slot, in the order in which the slots were made. */
  private numberClasses(): void {
    const { slots } = this.flows;
    const roots = new IndexVec<ClosureId, SlotId>();
    for (const slot of slots.ids()) {
      const root = slots.find(slot);
      if (!this.classOfRoot.has(root) && slots.node(root).kind === "fn") this.classOfRoot.set(root, roots.push(root));
    }
    // A class mentions other classes, so every root has its id before the first class is made.
    for (const [id, root] of roots.entries()) {
      const node = slots.node(root);
      if (node.kind !== "fn") continue;
      const members = [...node.members].sort((a, b) => a - b).map((def) => this.member(def));
      this.classes.push({
        id,
        members,
        params: node.params.map((param) => this.tree(param)),
        result: this.tree(node.result),
        ownState: members.some(({ def }) => this.byDef.get(def)?.captures.some(({ storage }) => storage === "own") ?? false),
        open: node.open,
      });
    }
  }

  private member(def: DefId): ClassMember {
    if (this.byDef.has(def)) return { kind: "lambda", def };
    return { kind: this.program.defs.get(def).kind === "externFn" ? "extern" : "function", def };
  }

  private tree(slot: Slot): ClassTree {
    if (slot === null) return NONE;
    const { slots } = this.flows;
    const node = slots.node(slot);
    switch (node.kind) {
      case "fn":
        return { kind: "fn", class: this.classOfRoot.get(slots.find(slot)) ?? bug("a function slot has no class") };
      case "inner":
        return { kind: "inner", inner: this.tree(node.inner) };
      case "tuple":
        return { kind: "tuple", elems: node.elems.map((elem) => this.tree(elem)) };
      default:
        return unreachable(node, "slot");
    }
  }

  private named(callee: FlowCallee): CallbackCallee {
    switch (callee.kind) {
      case "direct":
      case "inline":
        return callee;
      case "param":
        return { kind: "param", param: callee.param, class: this.classOf(callee.at) };
      case "class":
        return { kind: "class", class: this.classOf(callee.at) };
      default:
        return unreachable(callee, "callee");
    }
  }

  private classOf(at: Typed): ClosureId {
    const tree = this.tree(at.slot);
    return tree.kind === "fn" ? tree.class : bug("a callee is not in a location of function type");
  }
}
