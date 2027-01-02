// The alias analysis: which names are references to a place, which are values of their own,
// and the programs for which neither gives the results of JavaScript.
//
//   graph      HIR of a function as operations on objects       alias-build*.ts, alias-ops.ts
//   paths      names of slots, positions in arrays              alias-paths.ts, alias-slot-types.ts, alias-index.ts, alias-slot-numbers.ts
//   moves      what an edit of an array does to positions       alias-edits.ts, alias-edit-places.ts, alias-moves.ts, alias-conditions.ts
//   flow       pairs of slots that hold one object              alias-pairs.ts, alias-state.ts, alias-transfer.ts, alias-flow.ts
//   calls      summaries of functions, and their effect         alias-summary.ts, alias-cover.ts, alias-calls.ts, alias-call-*.ts, alias-solve.ts
//   modules    constants of a module that name a place          alias-modules.ts
//   sharing    names of a callee that lead to one array          alias-sharing.ts
//   judgement  what is read after a write; diagnostics          alias-events.ts, alias-check.ts, alias-report.ts, alias-names.ts
//   narrowing  whether a tested place still has its value       alias-marks.ts, alias-narrow*.ts
//
// **Why an accepted program behaves as in JavaScript.** The claim is that every name that is
// not a binding alias can be compiled as an independent value, moved or cloned at the will
// of a later pass. In the output each slot (a variable, a field, an element, a captured
// value) has a value of its own, and the program differs from JavaScript only when it reads
// a slot whose object was written through another slot.
//
// - *Pairs.* The flow analysis keeps, for every point, a set of pairs of slots that contains
//   each two slots which can hold one object and are both still named. A pair is added where
//   the value of a slot is copied, together with the pairs of its source: a pair with one
//   side in the source gives one with that side in the copy, and a pair with both sides in the
//   source gives one inside the copy. It leaves the set only when one side is overwritten or
//   removed in every execution, when its condition (two positions are equal) is false, when one
//   side is never named again, or when another pair of the set stands for it.
// - *Positions.* They are compared with "can be equal" wherever a pair is looked up and with
//   "is equal in every execution" wherever one is dropped. An operation that moves elements,
//   an assignment to an integer variable and a call rewrite every position they can change:
//   those in pairs, in aliases, and in the slots that the operation itself has read and not
//   yet stored. An integer that is stored in a field is a position too, from the read on that gave
//   it: two reads of one field give one position when nothing between them can write the field
//   (`alias-slot-numbers.ts`). What is not known becomes an interval or "any position". A path whose end is
//   unknown stands for everything below it.
// - *Writes.* At a write, every pair with a side at or above the written object gives a slot
//   that now holds an old value, and the program is accepted only when no path from there
//   reads that slot before it is overwritten. The search follows the slot through the same
//   changes of positions. So every read finds the value the object has in JavaScript, whether
//   the slot got its value by a move or by a clone.
// - *Binding aliases.* An alias has no storage: it is accepted when no operation replaces,
//   removes or moves its place between its initialisation and its last use, so it denotes the
//   slot its object is in. An alias of an absent optional ends when the place is filled.
// - *Calls.* A call is the sum of what the callee can do. Its summary lists every path below a
//   name of the caller that it writes, that it reads or that it passes on, every pair it can
//   leave, and every name of the caller that one of its writes makes old, each at the position
//   it has when the function returns; the caller checks all of them against its own pairs. A
//   callee is analysed as if its parameters, captured variables and the module-level bindings
//   were disjoint. Where two of them overlap, the result holds as long as no path written
//   through one meets a path used through another, because then no statement of the callee can
//   tell that they are one storage; every other call is rejected. An argument the callee only
//   looks at is the place of the caller under the same condition, and a second name of the
//   object where the condition fails. A callee that is not known by name has the sum of the
//   summaries of all that it can be.
// - *The host.* Any exported function can run after any other one, so the pairs of
//   module-level slots at the end of one are there at the start of each.
// - *Fixpoints.* Pairs, summaries and the pairs between calls of the host grow in rounds. At the
//   head of a loop, in a recursion and between calls, positions that differ from round to
//   round are replaced by what covers all of them, so the rounds end and nothing is left out.
//   Where there are many pairs, a round has the new ones alone. That finds what follows from
//   them and decides nothing: a last round with all pairs has to find no other one.
// - *Limits.* The length of a path in records that contain records of their own type
//   (`OCCURRENCES`), the number of pairs, also of those between calls of the host (`MANY`),
//   and the number of paths of one kind in a summary (`MANY_ENTRIES`) are limited. Beyond a
//   limit, entries are replaced by fewer and shorter ones that stand for all of them, never
//   left out, and a replaced entry is not added again. This can reject a program that is
//   correct and accepts none that is not.
//
// Operations the analysis does not know (those of a view or a reactive dialect) keep what they
// get in storage that is always read. Where one of these steps cannot be proven the program is
// rejected; none is assumed.

import type { HirExpr, HirFnDef, HirProgram } from "../hir/nodes.ts";
import { bug } from "../support/assert.ts";
import type { Diagnostics } from "../support/diag.ts";
import type { DefId, ExprId, LocalId, TyId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { AliasFacts, LocalAliasing, ParamMode, ReadKind, ResultAliasing, StorageName } from "./alias-facts.ts";
import { namesResult, paramOf, writesCaptured, writesEnvironment, writesLocal, writesParam } from "./alias-calls.ts";
import type { ValueRead } from "./alias-context.ts";
import type { EventLog } from "./alias-events.ts";
import { reportNarrowings } from "./alias-narrowing.ts";
import type { CallInfo, Op } from "./alias-ops.ts";
import { reportViolations } from "./alias-report.ts";
import type { Root } from "./alias-paths.ts";
import { Sharing } from "./alias-sharing.ts";
import { type Solution, solve } from "./alias-solve.ts";
import type { ClosureFacts, ClosureLocation, LambdaFacts } from "./closure-facts.ts";

/**
 * Analyses a monomorphic program for which the closure analysis reported nothing. Reports
 * MT7030, MT7031, MT7032 and MT7033. The facts are complete also then, and mean nothing for the
 * functions concerned.
 */
export function analyzeAliases(program: HirProgram, types: TypeInterner, closures: ClosureFacts, diagnostics: Diagnostics): AliasFacts {
  const solution = solve(program, types, closures);
  reportViolations(solution, diagnostics);
  reportNarrowings(solution, diagnostics);
  return new Facts(program, closures, solution);
}

const OWNED: LocalAliasing = { kind: "owned" };
const VALUE: ResultAliasing = { kind: "value" };

class Facts implements AliasFacts {
  private readonly aliases = new Set<LocalId>();
  private readonly written = new Set<LocalId>();
  /** The variables a name is made from. */
  private readonly sources = new Map<LocalId, readonly LocalId[]>();
  private readonly taken = new Map<ExprId, ReadKind>();
  private readonly copied = new Set<ExprId>();
  /** The `call` nodes. */
  private readonly calls = new Map<ExprId, CallInfo>();
  private readonly sharing: Sharing;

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
        const kind = read.path.deep || !isSlot(read) ? "read" : readKind(sink.log, read);
        if (kind === "read") continue;
        for (const expr of read.exprs) this.taken.set(expr, kind);
        for (const local of read.chain) this.written.add(local);
      }
      for (const { ops } of fn.body.blocks) for (const op of ops) this.addOperation(op, sink.passed);
    }
    for (const lambda of closures.lambdas) if (lambda.kind === "static") this.addCaptures(lambda);
    this.sharing = new Sharing(solution.functions.flatMap(({ result }) => result.sink.shared));
  }

  /**
   * A static lambda gets a variable it writes as a `mut` parameter at every use of it, also
   * where no code calls it and no write goes through the variable. The names the variable goes
   * through are borrowed in the same way.
   */
  private addCaptures({ def, captures }: LambdaFacts): void {
    const pending = captures.flatMap(({ local }) => (this.writesCapture(def, local) ? [local] : []));
    for (let local = pending.pop(); local !== undefined; local = pending.pop()) {
      if (this.written.has(local)) continue;
      this.written.add(local);
      pending.push(...(this.sources.get(local) ?? []));
    }
  }

  private addOperation(op: Op, passed: ReadonlySet<LocalId>): void {
    if (op.kind === "call") this.calls.set(op.call.expr, op.call);
    if (op.kind === "bind" || op.kind === "hold") {
      const { root } = op.kind === "bind" ? op.src : op.place;
      if (root.kind === "local") this.sources.set(op.local, [...(this.sources.get(op.local) ?? []), root.local]);
    }
    if (op.kind === "hold" && !this.solution.context.isAlias(op.local)) for (const expr of op.place.exprs) this.copied.add(expr);
    // The read of a later argument can take a part out of the object, also where no argument writes.
    else if (op.kind === "arg" && !passed.has(op.local)) for (const expr of op.src.exprs) this.copied.add(expr);
  }

  local(local: LocalId): LocalAliasing {
    const { ty } = this.program.locals.get(local);
    if (!this.aliases.has(local) || !this.isAggregate({ kind: "local", local }, ty)) return OWNED;
    return { kind: "alias", written: this.written.has(local), optional: this.solution.context.types.get(ty).kind === "option" };
  }

  /** A function value is an aggregate when calling it can write its environment. Otherwise a second value of it is the same. */
  private isAggregate(at: ClosureLocation, ty: TyId): boolean {
    const { paths, types } = this.solution.context;
    if (types.get(paths.strip(ty)).kind !== "fn") return true;
    let tree = this.closures.classesAt(at);
    while (tree.kind === "inner") tree = tree.inner;
    if (tree.kind !== "fn") return false;
    const { ownState, members } = this.closures.classes.get(tree.class);
    return ownState || members.some(({ def }) => this.writesEnvironment(def));
  }

  modulePlace(def: DefId): HirExpr | null {
    return this.solution.moduleNames.get(def)?.place ?? null;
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

  sharesArray(a: StorageName, b: StorageName): boolean {
    const [as, bs] = [this.rootsOf(a), this.rootsOf(b)];
    return as.some((first) => bs.some((second) => this.sharing.has(first, second)));
  }

  private rootsOf(name: StorageName): readonly Root[] {
    const { roots } = this.solution.context.paths;
    return name.kind === "global" ? [roots.global(name.def)] : [roots.ofLocal("local", name.local), roots.ofLocal("cell", name.local), roots.ofLocal("foreign", name.local)];
  }

  result(fn: DefId): ResultAliasing {
    const def = this.program.defs.get(fn);
    if (def.kind !== "fn" || this.isInline(def)) return VALUE;
    const returned = this.solution.context.summary(fn)?.returned;
    // As for a local: a name of such a function value is a value, which leads to no place.
    if (returned?.kind !== "place" || !this.isAggregate({ kind: "result", fn }, def.ret)) return VALUE;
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
    return this.taken.get(expr) ?? "read";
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

function readKind(log: EventLog, { path, position, append }: ValueRead): ReadKind {
  if (log.slot(path, position, "value") === "unread") return "take";
  return append !== null && log.slotWithout(path, position, append) === "unread" ? "takeToReplace" : "read";
}

/** A whole variable is moved by the ownership pass; a field, an element, a cell and a module-level binding stay allocated. */
function isSlot({ path }: ValueRead): boolean {
  return path.steps.length > 0 || path.root.kind === "global" || path.root.kind === "cell";
}
