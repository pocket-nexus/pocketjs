// The alias analysis: which names are references to a place, which are values of their own,
// and the programs for which neither gives the results of JavaScript.
//
//   graph      HIR of a function as operations on objects       alias-build*.ts, alias-ops.ts
//   paths      names of slots, positions in arrays              alias-paths.ts, alias-index.ts, alias-edits.ts
//   flow       pairs of slots that hold one object              alias-state.ts, alias-transfer.ts, alias-flow.ts
//   calls      summaries of functions                           alias-summary.ts, alias-calls.ts, alias-solve.ts
//   judgement  what is read after a write; diagnostics          alias-events.ts, alias-check.ts, alias-report.ts
//
// **Why an accepted program behaves as in JavaScript.** The claim is that every name that is
// not a binding alias can be compiled as an independent value, moved or cloned at the will
// of a later pass. In the output each slot (a variable, a field, an element, a captured
// value) has a value of its own, and the program differs from JavaScript only when it reads
// a slot whose object was written through another slot. The flow analysis keeps, for every
// point, a set of pairs of slots that contains each two slots which can hold one object and
// are both still named: a pair is added where the value of a slot is copied, together with
// the pairs of its source, and leaves the set only when one side is overwritten or removed in
// every execution, or is never named again. Positions are compared with "can be equal"
// wherever a pair is looked up and with "is equal in every execution" wherever one is
// dropped; a path whose end is unknown stands for everything below it. At a write, every
// pair with a side at or above the written object gives a slot that now holds an old value,
// and the program is accepted only when no path from there reads that slot before it is
// overwritten. So every read finds the value the object has in JavaScript, whether the slot
// got its value by a move or by a clone. A binding alias has no storage: it is accepted when
// no operation replaces, removes or moves its place between its initialisation and its last
// use, so it denotes the slot its object is in. A call is the sum of what the callee can do:
// its summary lists every write below a name of the caller, every pair it can leave, and
// every name of the caller that one of its writes makes old; the caller checks all three
// against its own pairs. A callee is analysed as if its parameters, captured variables and
// the module-level bindings were disjoint, and a call for which that is false and one of
// them is written is rejected. Operations the analysis does not know (those of a view or a
// reactive dialect) keep what they get in storage that is always read. Where one of these
// steps cannot be proven the program is rejected; none is assumed.

import type { HirFnDef, HirProgram } from "../hir/nodes.ts";
import { bug } from "../support/assert.ts";
import type { Diagnostics } from "../support/diag.ts";
import type { DefId, ExprId, LocalId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { AliasFacts, LocalAliasing, ParamMode, ReadKind, ResultAliasing } from "./alias-facts.ts";
import { namesResult, paramOf, writesCaptured, writesEnvironment, writesLocal, writesParam } from "./alias-calls.ts";
import type { ValueRead } from "./alias-context.ts";
import type { CallInfo, Op } from "./alias-ops.ts";
import { reportViolations } from "./alias-report.ts";
import { type Solution, solve } from "./alias-solve.ts";
import type { ClosureFacts } from "./closure-facts.ts";

/**
 * Analyses a monomorphic program for which the closure analysis reported nothing. Reports
 * MT7030, MT7031 and MT7032. The facts are complete also then, and mean nothing for the
 * functions concerned.
 */
export function analyzeAliases(program: HirProgram, types: TypeInterner, closures: ClosureFacts, diagnostics: Diagnostics): AliasFacts {
  const solution = solve(program, types, closures);
  reportViolations(solution, diagnostics);
  return new Facts(program, closures, solution);
}

const OWNED: LocalAliasing = { kind: "owned" };
const VALUE: ResultAliasing = { kind: "value" };

class Facts implements AliasFacts {
  private readonly aliases = new Set<LocalId>();
  private readonly written = new Set<LocalId>();
  private readonly taken = new Set<ExprId>();
  private readonly copied = new Set<ExprId>();
  /** The `call` nodes. */
  private readonly calls = new Map<ExprId, CallInfo>();

  constructor(
    private readonly program: HirProgram,
    private readonly closures: ClosureFacts,
    private readonly solution: Solution,
  ) {
    for (const { fn, result } of solution.functions) {
      const { sink } = result;
      for (const local of sink.aliases) this.aliases.add(local);
      for (const { chain } of sink.writes) for (const local of chain) this.written.add(local);
      for (const local of sink.rewritten) this.written.add(local);
      for (const read of sink.reads) {
        if (read.path.deep || !isSlot(read) || sink.log.slot(read.path, read.position, false) !== "unread") continue;
        for (const expr of read.exprs) this.taken.add(expr);
        for (const local of read.chain) this.written.add(local);
      }
      for (const { ops } of fn.body.blocks) for (const op of ops) this.addOperation(op);
    }
  }

  private addOperation(op: Op): void {
    if (op.kind === "call") this.calls.set(op.call.expr, op.call);
    else if (op.kind === "hold" && !this.solution.context.isAlias(op.local)) for (const expr of op.place.exprs) this.copied.add(expr);
  }

  local(local: LocalId): LocalAliasing {
    const { ty } = this.program.locals.get(local);
    if (!this.aliases.has(local) || !this.isAggregate(local)) return OWNED;
    return { kind: "alias", written: this.written.has(local), optional: this.solution.context.types.get(ty).kind === "option" };
  }

  /** A function value is an aggregate when calling it can write its environment. Otherwise a second value of it is the same. */
  private isAggregate(local: LocalId): boolean {
    const { paths, types } = this.solution.context;
    if (types.get(paths.strip(this.program.locals.get(local).ty)).kind !== "fn") return true;
    let tree = this.closures.classesAt({ kind: "local", local });
    while (tree.kind === "inner") tree = tree.inner;
    if (tree.kind !== "fn") return false;
    const { ownState, members } = this.closures.classes.get(tree.class);
    return ownState || members.some(({ def }) => this.writesEnvironment(def));
  }

  paramMode(fn: DefId, index: number): ParamMode {
    const def = this.fn(fn);
    const param = def.params[index]?.local ?? bug(`function ${def.name} has no parameter ${index}`);
    const summary = this.isInline(def) ? null : this.solution.context.summary(fn);
    return (summary === null ? this.written.has(param) : writesLocal(summary, param)) ? "mut" : "value";
  }

  argMode(call: ExprId, index: number): ParamMode {
    const info = this.calls.get(call);
    return info !== undefined && writesParam(this.solution.context, info, index) ? "mut" : "value";
  }

  captureMode(lambda: DefId, local: LocalId): ParamMode {
    const running = [lambda];
    // Two lambdas of one call run interleaved, so each sees what the other one writes.
    for (const { lambdas } of this.calls.values()) if (lambdas.some(({ def }) => def === lambda)) for (const { def } of lambdas) running.push(def);
    return running.some((def) => this.writesCapture(def, local)) ? "mut" : "value";
  }

  private writesCapture(lambda: DefId, local: LocalId): boolean {
    const capture = this.closures.lambda(lambda).captures.find((other) => other.local === local);
    if (capture === undefined) return false;
    const summary = this.isInline(this.fn(lambda)) ? null : this.solution.context.summary(lambda);
    return capture.assigned || (summary === null ? this.written.has(local) : writesCaptured(summary, local));
  }

  writesEnvironment(lambda: DefId): boolean {
    return writesEnvironment(this.solution.context, lambda);
  }

  result(fn: DefId): ResultAliasing {
    const def = this.program.defs.get(fn);
    if (def.kind !== "fn" || this.isInline(def)) return VALUE;
    const returned = this.solution.context.summary(fn)?.returned;
    if (returned?.kind !== "place") return VALUE;
    const { root } = returned.path;
    const optional = this.solution.context.types.get(def.ret).kind === "option";
    if (root.kind === "global") return { kind: "place", root: { kind: "global", def: root.def }, steps: returned.steps, optional };
    const index = def.params.findIndex((_, i) => root.kind === "local" && paramOf(this.solution.context, fn, i) === root.local);
    if (index < 0) return bug("a place function returns a place of no parameter");
    return { kind: "place", root: { kind: "param", index }, steps: returned.steps, optional };
  }

  callResult(call: ExprId): ResultAliasing {
    const info = this.calls.get(call);
    return info === undefined || info.direct === null || !namesResult(this.solution.context, info) ? VALUE : this.result(info.direct);
  }

  read(expr: ExprId): ReadKind {
    return this.taken.has(expr) ? "take" : "read";
  }

  hold(expr: ExprId): "place" | "value" {
    return this.copied.has(expr) ? "value" : "place";
  }

  private fn(id: DefId): HirFnDef {
    const def = this.program.defs.get(id);
    return def.kind === "fn" ? def : bug(`definition ${id} is not a function`);
  }

  private isInline(def: HirFnDef): boolean {
    return (def.role === "lambda" || def.role === "thunk") && this.closures.lambda(def.id).kind === "inline";
  }
}

/** A whole variable is moved by the ownership pass; a field, an element, a cell and a module-level binding stay allocated. */
function isSlot({ path }: ValueRead): boolean {
  return path.steps.length > 0 || path.root.kind === "global" || path.root.kind === "cell";
}
