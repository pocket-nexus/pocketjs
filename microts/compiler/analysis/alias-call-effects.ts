// The effect of a call: the summary of each function it can run, in the caller's names.
//
// A callee is analysed as if its parameters, captured variables and the module-level
// bindings were disjoint. Where two of them are one storage in the caller, or one is a part
// of the other, the analysis of the callee is right as long as no path it writes through one
// of them can meet a path it reads or writes through another one (`recordOverlaps`).

import type { DefId, LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { WriteRecord } from "./alias-context.ts";
import { type Place, Translation } from "./alias-call-names.ts";
import { argumentOf, isLent, namesResult } from "./alias-calls.ts";
import { END, UNKNOWN } from "./alias-index.ts";
import type { CallInfo, CallOp } from "./alias-ops.ts";
import { contains, isExactPath, isStrict, type Path, PathPairs, PathTable, relate, type Root, type Tail } from "./alias-paths.ts";
import { stepsBelow } from "./alias-resolve.ts";
import { sharedNames } from "./alias-sharing.ts";
import { type Cause, causeAt, type Dup, following, type Share } from "./alias-pairs.ts";
import type { Alias, Found, State } from "./alias-state.ts";
import type { Effect, Summary, SummaryWrite } from "./alias-summary.ts";
import type { Transfer } from "./alias-transfer.ts";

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
  readonly from: Origins;
  readonly cause: Cause;
}

/** The function that knows both sides of an edge, and its name for the second one. */
interface Origins {
  readonly def: DefId;
  readonly root: Root;
}

/** A pair after the call. `a` is a name the callee made; `b` can be one that the caller had before. */
interface Made {
  readonly a: Path;
  readonly b: Path;
  readonly found: Found;
  readonly cause: Cause;
}

export function applyCall(run: Transfer, state: State, op: CallOp): void {
  const { call, span } = op;
  const { context } = run;
  const targets = call.targets.flatMap((def): Target[] => {
    const summary = context.summary(def);
    return summary === null ? [] : [{ def, summary, names: new Translation(run, state, call, def) }];
  });
  const used = usedDuring(call);
  for (const target of targets) {
    recordOverlaps(run, op, target, recordWrites(run, state, op, target, used));
    recordDemands(run, state, op, target);
  }
  recordReads(run, state, op, targets, used);

  // What the callee found is named before it changes anything; what it leaves, by positions
  // that hold after all its changes of arrays. An integer variable it assigns is a part of either.
  const edges = withAlternatives(run, state, call, targets.flatMap(({ def, summary, names }) => summary.dups.flatMap((dup) => translateDup(def, names, dup, span))));
  const made = pairsAfter(run, state, edges, targets.flatMap(({ summary }) => summary.writes));
  const results = targets.flatMap((target) => placeOfResult(run, state, call, target) ?? []);
  const demanded = targets.flatMap((target) => target.summary.demands.flatMap((demand) => (demand.path.root.kind === "old" ? [] : { target, demand, place: target.names.place(demand.path) })));
  const replaced = targets.length === 1 && call.targets.length === 1 ? targets.flatMap(({ summary, names }) => summary.replaced.flatMap((path) => names.place(path) ?? [])) : [];
  // Only the log depends on the answer.
  const entangled = run.issues === null ? [] : replaced.map(({ path }) => isEntangled(state, path, targets));
  const slotOf = (path: Path): { readonly path: Path; readonly when: null } => ({ path, when: null });
  const earlier = made.filter(({ found }) => found === "before");
  const later = [...made.map(({ a }) => a), ...made.map(({ b }) => b), ...results.map(({ path }) => path), ...demanded.map(({ place }) => place?.path ?? run.slotOf(call.result)), ...replaced.map(({ path }) => path)];
  let after: readonly (Path | null)[] = [];
  const before = state.follow(earlier.map(({ b }) => slotOf(b)), "before", () => {
    const moved = state.follow(later.map(slotOf), "after", () => {
      for (const { summary, names } of targets) for (const write of summary.writes) applyWrite(run, state, names, write);
    });
    after = moved.map((slot) => slot?.path ?? null);
  });
  const next = after[Symbol.iterator]();
  const take = (count: number): readonly (Path | null)[] => Array.from({ length: count }, () => next.next().value ?? null);
  const [lefts, rights, places, stale, overwritten] = [take(made.length), take(made.length), take(results.length), take(demanded.length), take(replaced.length)];

  overwritten.forEach((slot, i) => {
    if (slot === null) return;
    if (entangled[i] === true) state.replace(slot, run.isOuter(slot.root));
    else run.replace(state, slot);
  });
  run.begin(state, call.result);
  const isGone = (path: Path): boolean => overwritten.some((slot) => slot !== null && isExactPath(slot) && contains(slot, path));
  let position = 0;
  made.forEach(({ found, cause }, i) => {
    const a = lefts[i] ?? null;
    const b = found === "before" ? (before[position++]?.path ?? null) : (rights[i] ?? null);
    // An earlier name whose slot the callee has given another object is none any more.
    if (a !== null && b !== null && !(found === "before" && isGone(b))) state.addDup(a, b, cause);
  });
  const isPlace = namesResult(context, call);
  results.forEach((result, i) => {
    const path = places[i] ?? null;
    if (path === null) return;
    if (isPlace) return void state.aliases.set(call.result, { ...result, path });
    // The value form of a place function reads the place: the result is one more name of the object there.
    const cause = causeAt(span, "returned");
    const shares = run.namesOf(state, path);
    state.addDup(run.slotOf(call.result), path, cause);
    state.addShares(run.slotOf(call.result), shares, (own) => following(cause, own));
    state.addInner(run.slotOf(call.result), shares, (own) => following(cause, own));
  });
  state.limitPairs();
  // The objects the callee wrote through another name hold an old value where its last name of them is.
  demanded.forEach(({ target, demand: { span: inside, cause }, place }, i) => {
    const path = stale[i] ?? null;
    if (place === null || path === null) return;
    run.recordDemand([{ other: path, cause: { ...cause, span, inside: cause.inside ?? cause.span } }], { info: call, target: target.def, inside, temporaries: NO_LOCALS, demand: cause }, span, path);
  });
}

/**
 * Whether the callee also writes the object that holds the slot through another name of it
 * (`a.n = 1; b.n = 2` for one object). A summary has no order of its writes, so the value the
 * callee gave the slot can be older than the other write: the log does not say that the slot
 * was overwritten, and a read of it after the call finds an old value. A slot that holds the
 * object itself ends its name of the object, whichever comes first.
 */
function isEntangled(state: State, slot: Path, targets: readonly Target[]): boolean {
  const others = state.dups.flatMap(({ a, b }) => [[a, b], [b, a]] as const).flatMap(([name, other]) => {
    const inside = relate(name, slot)?.above ?? null;
    return inside !== null && isStrict(inside) ? [other] : [];
  });
  return others.length > 0 && targets.some(({ summary, names }) => summary.writes.some(({ path }) => {
    const written = names.place(path);
    return written !== null && others.some((other) => relate(other, written.path) !== null);
  }));
}

/**
 * The pairs that exist after the call. The callee knows the pairs it made but not that the
 * objects it found had other names: an object that it took from the place `b` is also the
 * object of every name `b` had before the call, and of whatever it took from those. It also
 * takes two of its own variables for disjoint: what it took from `b` through one of them is
 * what it took from `b` through another one.
 */
function pairsAfter(run: Transfer, state: State, edges: readonly Edge[], writes: readonly SummaryWrite[]): readonly Made[] {
  const { paths } = run;
  const inside = (tail: Tail): Tail => positionsAfter(tail, writes);
  const out: Made[] = edges.filter(({ past }) => !past).map(({ a, b, cause }) => ({ a, b, found: "after", cause }));
  const taken = edges.filter(({ past }) => past);
  const byRoot = new Map<Root, Edge[]>();
  for (const edge of taken) byRoot.set(edge.b.root, [...(byRoot.get(edge.b.root) ?? []), edge]);
  // Objects with many names lead to the same pair in many ways.
  const [before, after] = [new PathPairs(), new PathPairs()];
  const add = (a: Path, b: Path, cause: Cause): void => void (after.add(a, b) && out.push({ a, b, found: "after", cause }));
  // Many names the callee made are of one object of the caller, whose names are looked up once.
  const names = new PathTable<readonly Share[]>();
  const addSecond = (slot: Path, other: Path, second: Edge, cause: Cause): void => {
    const relation = relate(second.b, other);
    if (relation === null) return;
    if (relation.above !== null) add(slot, paths.extend(second.a, inside(relation.above)), cause);
    else if (relation.below !== null) add(paths.extend(slot, inside(relation.below)), second.a, cause);
  };
  for (const { a, b, from, cause } of taken) {
    for (const second of byRoot.get(b.root) ?? []) if (second.from.def === from.def && second.from.root.id < from.root.id) addSecond(a, b, second, cause);
    for (const { at, other, cause: own } of names.of(b, () => run.namesOf(state, b))) {
      const made = following(cause, own);
      const slot = paths.extend(a, inside(at));
      if (!before.add(slot, other)) continue;
      out.push({ a: slot, b: other, found: "before", cause: made });
      for (const second of byRoot.get(other.root) ?? []) addSecond(slot, other, second, made);
    }
  }
  return out;
}

/** The steps inside an object the callee took, whose arrays it can have changed under any name. */
function positionsAfter(tail: Tail, writes: readonly SummaryWrite[]): Tail {
  const moves = writes.some(({ effect }) => effect === "move");
  return {
    ...tail,
    steps: tail.steps.map((step) => (step.kind === "elem" ? { kind: "elem", index: moves ? UNKNOWN : step.index.filter(({ base }) => base !== END) } : step)),
  };
}

function usedDuring(call: CallInfo): ReadonlySet<LocalId> {
  const all = [...call.args, call.env, ...call.captures.map(({ temp }) => temp)];
  return new Set(all.filter((local) => local !== null));
}

function translateDup(def: DefId, names: Translation, { a, b, cause: made }: Dup, span: Span): readonly Edge[] {
  const [slot, source] = a.root.kind === "old" ? [b, a] : [a, b];
  const left = names.place(slot);
  const right = names.place(source);
  if (left === null || right === null) return [];
  return [{ a: left.path, b: right.path, past: source.root.kind === "old", from: { def, root: source.root }, cause: { ...made, span, local: null, inside: made.inside ?? made.span } }];
}

/**
 * Marks the pairs of a result that can be one object of the caller or another one. Two names
 * of which nothing says that they can have one object have two.
 */
function withAlternatives({ paths }: Transfer, state: State, { result }: CallInfo, edges: readonly Edge[]): readonly Edge[] {
  const isResult = ({ a, past }: Edge): boolean => past && a.root.kind === "local" && a.root.local === result && paths.isTemporary(result);
  const isOther = (x: Path, y: Path): boolean => relate(x, y) === null && !state.dups.some(({ a, b }) => (relate(a, x) !== null && relate(b, y) !== null) || (relate(a, y) !== null && relate(b, x) !== null));
  return edges.map((edge) => {
    const isAlternative = isResult(edge) && edges.some((other) => isResult(other) && relate(edge.a, other.a) !== null && isOther(edge.b, other.b));
    return isAlternative ? { ...edge, cause: { ...edge.cause, origin: "alternative" } } : edge;
  });
}

/** The place the function returns, in the caller's names; null for a function that returns a value. */
function placeOfResult(run: Transfer, state: State, call: CallInfo, { summary: { returned }, names }: Target): Alias | null {
  const place = returned.kind === "place" ? names.place(returned.path) : null;
  if (returned.kind !== "place" || place === null) return null;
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
  state.forgetNumbers(slot);
  // The slot can be one of any array below a deep path.
  if (slot.deep) run.change(state, slot, { kind: "grow", most: Infinity });
  const last = slot.steps.at(-1);
  if (last?.kind === "elem") run.change(state, { root: slot.root, steps: slot.steps.slice(0, -1), deep: false }, { kind: "grow", most: Infinity });
}

// ------------------------------------------------------------------------------------
// The record of the call
// ------------------------------------------------------------------------------------

interface Written {
  /** The variable of the callee it starts at. */
  readonly root: Root;
  readonly place: Place;
  readonly record: WriteRecord;
}

/** Checks each write of the callee against the names of the caller. */
function recordWrites(run: Transfer, state: State, { call, span }: CallOp, { def, summary, names }: Target, used: ReadonlySet<LocalId>): readonly Written[] {
  if (run.issues === null) return [];
  return summary.writes.flatMap(({ path, effect, scalar, span: inside }): Written[] => {
    const place = names.place(path);
    if (place !== null) checkSorting(run, state, place, span);
    const record = place === null ? null : run.recordWrite(state, { path: place.path, effect, scalar, span, chain: place.chain, call: { info: call, target: def, inside, temporaries: used, demand: null }, fills: false });
    return place === null || record === null ? [] : [{ root: path.root, place, record }];
  });
}

/**
 * A path the callee writes through one of its variables must not meet a path it uses through
 * another one. What it reads through a value that it only looks at can be a value of its own
 * instead: the argument is then a second name of the object, which the rule for a written
 * object with two names judges.
 */
function recordOverlaps(run: Transfer, { call, span }: CallOp, { summary, names }: Target, writes: readonly Written[]): void {
  const { issues } = run;
  if (issues === null || writes.length === 0) return;
  const report = (written: Written, other: Place): void => {
    const { temporary } = other;
    if (temporary !== null && isLent(run, call, temporary)) return run.recordOverlap(temporary, written.record);
    const inside = written.record.call?.inside ?? span;
    issues.push({ kind: "overlap", span, written: written.place.path, other: other.path, otherSpan: (temporary === null ? null : argumentOf(run, temporary)?.span) ?? span, inside });
  };
  const uses = [...summary.reads.map((path) => ({ path, isPlace: false })), ...(summary.returned.kind === "place" ? [{ path: summary.returned.path, isPlace: true }] : [])];
  // Most functions write through one name, and then nothing they use through it is a question.
  const writesBeside = new Map<Root, readonly Written[]>();
  const beside = (root: Root): readonly Written[] => {
    const known = writesBeside.get(root) ?? writes.filter((written) => written.root !== root);
    writesBeside.set(root, known);
    return known;
  };
  for (const { path, isPlace } of uses) {
    const others = beside(path.root);
    const place = others.length === 0 ? null : names.place(path);
    if (place === null) continue;
    for (const written of others) {
      const relation = relate(written.place.path, place.path);
      // The result names a place of the caller, in which nothing may put another object.
      if (relation !== null && (!isPlace || (relation.above !== null && replaces(written.record.effect)))) report(written, place);
    }
  }
  writes.forEach((first, i) => {
    if (beside(first.root).length === 0) return;
    for (const second of writes.slice(i + 1)) if (first.root !== second.root && relate(first.place.path, second.place.path) !== null) report(first, second.place);
  });
  for (const path of [...summary.reads, ...summary.writes.map((write) => write.path)]) {
    const others = beside(path.root);
    const other = others.length === 0 ? null : names.place(path);
    if (other !== null) for (const { root, place } of others) run.recordShared(sharedNames(root, place.path, path.root, other.path));
  }
}

/** A place the callee reaches through an argument was checked where the argument names it. */
function checkSorting(run: Transfer, state: State, place: Place, span: Span): void {
  if (place.temporary === null) run.checkSorting(state, place, span);
}

function replaces(effect: Effect): boolean {
  return effect !== "append";
}

/** What the callee reads, and the places it gets, which have to hold their objects until the call. */
function recordReads(run: Transfer, state: State, { call, span }: CallOp, targets: readonly Target[], used: ReadonlySet<LocalId>): void {
  if (run.issues === null) return;
  for (const local of used) {
    run.log({ kind: "use", local });
    run.log({ kind: "pass", path: state.aliases.get(local)?.path ?? run.slotOf(local) });
  }
  for (const { summary, names } of targets) {
    for (const [paths, event] of [[summary.reads, { kind: "read", isPart: true }], [summary.passed, { kind: "pass" }]] as const) {
      for (const path of paths) {
        const place = names.place(path);
        if (place === null) continue;
        checkSorting(run, state, place, span);
        run.log({ ...event, path: place.path });
      }
    }
  }
  if (call.targets.length > 0) run.log({ kind: "call" });
}

/**
 * Checks the names that the callee's writes leave with an old value and that the caller has
 * for the objects it passed: the callee wrote such an object through a name of its own and
 * says under which name of the caller it found it.
 */
function recordDemands(run: Transfer, state: State, { call, span }: CallOp, { def, summary, names }: Target): void {
  for (const { path, span: inside, cause } of summary.demands) {
    const place = path.root.kind === "old" ? names.place(path) : null;
    if (place === null) continue;
    const stale = state.shares(place.path).map(({ other, cause: made }) => ({ other, cause: made }));
    run.recordDemand(stale, { info: call, target: def, inside, temporaries: NO_LOCALS, demand: cause }, span, place.path);
  }
}

const NO_LOCALS: ReadonlySet<LocalId> = new Set();
