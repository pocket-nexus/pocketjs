// Calls: the mode of each argument, and the effect of a callee's summary on the state of
// the caller.

import { bug, unreachable } from "../support/assert.ts";
import type { DefId, LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { Context } from "./alias-context.ts";
import { type Index, UNKNOWN } from "./alias-index.ts";
import type { ArgOp, CallInfo, CallOp } from "./alias-ops.ts";
import { mapIndices, type Path, relate, type Root, rootPath } from "./alias-paths.ts";
import { stepsBelow, valueOf } from "./alias-resolve.ts";
import type { Alias, Cause, Dup, State } from "./alias-state.ts";
import { EMPTY_SUMMARY, type Summary, type SummaryWrite } from "./alias-summary.ts";
import type { Transfer } from "./alias-transfer.ts";

// ------------------------------------------------------------------------------------
// Modes
// ------------------------------------------------------------------------------------

/** Whether the function writes through its parameter. The assignment of the variable does not count. */
export function writesLocal(summary: Summary, local: LocalId): boolean {
  return summary.writes.some(({ path, effect }) => path.root.kind === "local" && path.root.local === local && (path.steps.length > 0 || effect !== "slot"));
}

/** Whether the function writes through a captured variable, or assigns it. */
export function writesCaptured(summary: Summary, local: LocalId): boolean {
  return summary.writes.some(({ path }) => path.root.kind === "local" && path.root.local === local);
}

export function paramOf(context: Context, fn: DefId, index: number): LocalId | null {
  const def = context.program.defs.get(fn);
  return def.kind === "fn" ? (def.params[index]?.local ?? null) : null;
}

export function writesParam(context: Context, call: CallInfo, index: number): boolean {
  return call.targets.some((target) => {
    const summary = context.summary(target);
    const param = paramOf(context, target, index);
    return summary !== null && param !== null && writesLocal(summary, param);
  });
}

/** The lambda writes captured values that its environment holds. */
export function writesEnvironment(context: Context, fn: DefId): boolean {
  const def = context.program.defs.get(fn);
  if (def.kind !== "fn" || (def.role !== "lambda" && def.role !== "thunk")) return false;
  const facts = context.closures.lambda(fn);
  const summary = context.summary(fn);
  if (facts.kind !== "escaping" || summary === null) return false;
  return facts.captures.some(({ local, storage }) => storage !== "cell" && writesCaptured(summary, local));
}

/** The place the call returns when the callee is a place function. */
function returnedPlace(context: Context, call: CallInfo): Extract<Summary["returned"], { readonly kind: "place" }> | null {
  const returned = call.direct === null ? undefined : context.summary(call.direct)?.returned;
  return returned?.kind === "place" ? returned : null;
}

/**
 * Whether the call names the place the callee returns. Where the callee gives its absent
 * parameter a value, the result is a part of the argument or a part of that new value, so
 * it is a value, and a second name of the argument when the argument is present.
 */
export function namesResult(context: Context, call: CallInfo): boolean {
  const { direct } = call;
  const root = returnedPlace(context, call)?.path.root;
  if (root === undefined || direct === null) return false;
  if (root.kind !== "local" || context.summary(direct)?.filled.includes(root.local) !== true) return true;
  return !call.unsure.some((index) => paramOf(context, direct, index) === root.local);
}

/** An argument the callee writes through, or returns a part of, is the caller's place. */
function isPlaceArgument(context: Context, { call, slot }: ArgOp): "written" | "named" | null {
  switch (slot.kind) {
    case "param": {
      if (writesParam(context, call, slot.index)) return "written";
      const root = returnedPlace(context, call)?.path.root;
      return root?.kind === "local" && call.direct !== null && paramOf(context, call.direct, slot.index) === root.local ? "named" : null;
    }
    case "capture":
      return "named";
    case "env":
      return call.targets.some((target) => writesEnvironment(context, target)) ? "written" : null;
    default:
      return unreachable(slot, "argument slot");
  }
}

/** The callee stores the argument somewhere, or returns it. */
function isKept(context: Context, { call, slot }: ArgOp): boolean {
  if (slot.kind !== "param") return false;
  return call.targets.some((target) => {
    const param = paramOf(context, target, slot.index);
    const isParam = (root: Root): boolean => (root.kind === "old" ? isParam(root.of) : root.kind === "local" && root.local === param);
    return context.summary(target)?.dups.some(({ a, b }) => isParam(a.root) || isParam(b.root)) ?? false;
  });
}

export function passArgument(run: Transfer, state: State, op: ArgOp): void {
  const { local, src, span, call } = op;
  const source = run.resolve(state, src);
  const mode = isPlaceArgument(run.context, op);
  const temporary = run.temporaryOf(source);
  if (mode === "written" && op.chosen && temporary !== null) {
    const places = state.shares(source.path).map(({ other, cause }) => ({ other, cause }));
    if (places.some(({ other }) => other.root.kind !== "old")) run.issues?.push({ kind: "chosen", span, call, places });
    state.filterDups(({ a, b }) => a.root !== temporary && b.root !== temporary);
  }
  // An argument of another type is a new value, also for a union of some of the members.
  if (mode !== null && src.conversion === "none") {
    const place = run.name(state, src, span);
    run.log({ kind: "bind", local });
    state.aliases.set(local, place);
    return;
  }
  state.aliases.delete(local);
  run.assign(state, run.slotOf(local), isKept(run.context, op) ? src : { ...src, exprs: [] }, { span, origin: "passed", local: null, width: false, inside: null });
}

// ------------------------------------------------------------------------------------
// The caller's names for the callee's roots
// ------------------------------------------------------------------------------------

interface Place {
  readonly path: Path;
  readonly chain: readonly LocalId[];
  /** The argument or captured variable it comes from. */
  readonly temporary: LocalId | null;
}

class Translation {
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
        return this.isOwnCapture(root.local) ? this.variable(root.local) : { path: rootPath(root), chain: [], temporary: null };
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

  private isOwnCapture(local: LocalId): boolean {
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

  private index(index: Index): Index {
    const out = new Map<number, Index[number]>();
    for (const t of index) {
      const position = this.params.get(t.base as LocalId);
      if (position === undefined) {
        out.set(t.base, t);
        continue;
      }
      const argument = this.call.indices[position];
      for (const value of argument === undefined || argument === null ? UNKNOWN : valueOf(this.state, argument)) {
        if (!out.has(value.base)) out.set(value.base, { base: value.base, lo: value.lo + t.lo, hi: value.hi + t.hi });
      }
    }
    return [...out.values()].sort((a, b) => a.base - b.base);
  }
}

// ------------------------------------------------------------------------------------
// The call
// ------------------------------------------------------------------------------------

interface Target {
  readonly def: DefId;
  readonly summary: Summary;
  readonly names: Translation;
}

/** A pair the callee leaves, in the caller's names. `past`: the second side is the object that was there before the call. */
interface Edge {
  readonly a: Path;
  readonly b: Path;
  readonly past: boolean;
  readonly cause: Cause;
}

export function applyCall(run: Transfer, state: State, op: CallOp): void {
  const { call, span } = op;
  const { context } = run;
  const targets = call.targets.flatMap((def): Target[] => {
    if (context.summary(def) === null) return [];
    return [{ def, summary: context.summary(def) ?? EMPTY_SUMMARY, names: new Translation(run, state, call, def) }];
  });
  const used = usedDuring(call);
  for (const target of targets) {
    recordWrites(run, state, op, target, used);
    recordDemands(run, state, op, target, false);
  }
  for (const local of used) {
    run.log({ kind: "use", local });
    run.log({ kind: "read", path: state.aliases.get(local)?.path ?? run.slotOf(local) });
  }
  for (const target of targets) recordDemands(run, state, op, target, true);
  run.log({ kind: "readOuter" });

  // The names of what the callee found, before it changes anything.
  const edges = targets.flatMap(({ summary, names }) => summary.dups.flatMap((dup) => translateDup(names, dup, span)));
  const made = pairsAfter(run, state, edges);
  const named = placeOfResult(run, state, call, targets);
  const result = namesResult(context, call) ? named : null;
  for (const { summary, names } of targets) for (const write of summary.writes) applyWrite(run, state, names, write);
  const [only] = targets;
  if (only !== undefined && call.targets.length === 1) {
    for (const path of only.summary.replaced) {
      const slot = only.names.place(path);
      if (slot !== null) run.replace(state, slot.path);
    }
  }
  run.begin(state, call.result);
  if (result !== null) state.aliases.set(call.result, result);
  else if (named !== null) state.addDup(run.slotOf(call.result), named.path, { span, origin: "returned", local: null, width: false, inside: null });
  for (const { a, b, cause } of made) state.addDup(a, b, cause);
}

/**
 * The pairs that exist after the call. The callee knows the pairs it made but not that the
 * objects it found had other names: an object that it took from the place `b` is also the
 * object of every name `b` had before the call, and of whatever it took from those.
 */
function pairsAfter(run: Transfer, state: State, edges: readonly Edge[]): readonly Omit<Dup, "when">[] {
  const { paths } = run;
  const out: Omit<Dup, "when">[] = edges.filter(({ past }) => !past);
  const taken = edges.filter(({ past }) => past);
  for (const { a, b, cause } of taken) {
    for (const { at, other, cause: own } of run.namesOf(state, b)) {
      const made: Cause = { ...cause, width: cause.width || own.width };
      const slot = paths.extend(a, at);
      out.push({ a: slot, b: other, cause: made });
      for (const second of taken) {
        const relation = relate(second.b, other);
        if (relation === null) continue;
        if (relation.above !== null) out.push({ a: slot, b: paths.extend(second.a, relation.above), cause: made });
        else if (relation.below !== null) out.push({ a: paths.extend(slot, relation.below), b: second.a, cause: made });
      }
    }
  }
  return out;
}

function usedDuring(call: CallInfo): ReadonlySet<LocalId> {
  const all = [...call.args, call.env, ...call.captures.map(({ temp }) => temp)];
  return new Set(all.filter((local) => local !== null));
}

function translateDup(names: Translation, { a, b, cause: made }: Dup, span: Span): readonly Edge[] {
  const [slot, source] = a.root.kind === "old" ? [b, a] : [a, b];
  const left = names.place(slot);
  const right = names.place(source);
  if (left === null || right === null) return [];
  return [{ a: left.path, b: right.path, past: source.root.kind === "old", cause: { ...made, span, local: null, inside: made.inside ?? made.span } }];
}

function placeOfResult(run: Transfer, state: State, call: CallInfo, [target]: readonly Target[]): Alias | null {
  const returned = returnedPlace(run.context, call);
  const place = returned === null || target === undefined ? null : target.names.place(returned.path);
  if (returned === null || place === null) return null;
  const isOption = run.context.types.get(run.paths.localType(call.result)).kind === "option";
  const argument = place.temporary === null ? undefined : state.aliases.get(place.temporary);
  const steps = argument === undefined ? returned.steps : stepsBelow(argument, returned.steps);
  return { path: place.path, steps, lifted: isOption, chain: place.chain };
}

/** The effect of a write on positions; the value it writes follows from the pairs of the summary. */
function applyWrite(run: Transfer, state: State, names: Translation, { path, effect }: SummaryWrite): void {
  const place = names.place(path);
  if (place === null) return;
  const slot = place.path;
  if (effect === "append") return run.change(state, slot, { kind: "grow", most: Infinity });
  if (effect === "move") return run.change(state, slot, { kind: "permute" });
  if (slot.root.kind === "local" && slot.steps.length === 0) run.setIndex(state, slot.root.local, UNKNOWN, null);
  state.forgetLengths(slot);
  const last = slot.steps.at(-1);
  if (last?.kind === "elem") run.change(state, { root: slot.root, steps: slot.steps.slice(0, -1), deep: false }, { kind: "grow", most: Infinity });
}

/** Checks each write of the callee against the names of the caller and against the other arguments. */
function recordWrites(run: Transfer, state: State, { call, span }: CallOp, { def, summary, names }: Target, used: ReadonlySet<LocalId>): void {
  if (run.issues === null) return;
  for (const { path, effect, scalar, span: inside } of summary.writes) {
    const place = names.place(path);
    if (place === null) continue;
    run.recordWrite(state, { path: place.path, effect, scalar, span, chain: place.chain, call: { info: call, target: def, inside, temporaries: used, demand: null }, fills: false });
    for (const other of used) {
      const alias = state.aliases.get(other);
      if (other === place.temporary || alias === undefined || relate(alias.path, place.path) === null) continue;
      run.issues.push({ kind: "overlap", span, written: place.path, other: alias.path, otherSpan: argumentSpan(run, other) ?? span, inside });
    }
  }
}

/**
 * Checks the names that the callee's writes leave with an old value. `own`: the arguments
 * themselves, which the callee has checked for its own code, so what counts is what follows
 * the call. Otherwise: the other names the caller has for their objects, which the callee
 * can reach during the call.
 */
function recordDemands(run: Transfer, state: State, { call, span }: CallOp, { def, summary, names }: Target, own: boolean): void {
  for (const { path, span: inside, cause } of summary.demands) {
    const place = names.place(path);
    if (place === null || (own && path.root.kind === "old")) continue;
    const stale = own ? [{ other: place.path, cause: { ...cause, span, inside: cause.inside ?? cause.span } }] : state.shares(place.path).map(({ other, cause: made }) => ({ other, cause: made }));
    run.recordDemand(stale, { info: call, target: def, inside, temporaries: NO_LOCALS, demand: cause }, span, place.path);
  }
}

const NO_LOCALS: ReadonlySet<LocalId> = new Set();

function argumentSpan(run: Transfer, temporary: LocalId): Span | null {
  for (const { ops } of run.fn.body.blocks) for (const op of ops) if (op.kind === "arg" && op.local === temporary) return op.span;
  return null;
}
