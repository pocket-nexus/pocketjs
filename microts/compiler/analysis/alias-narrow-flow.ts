// The values that the narrowed places of one function can have, over its graph.
//
// The state has two parts. `hidden`: for a place and a function that reads it, the values
// that the place can have without the checker having seen why, each set with the write that
// is the reason. A place without an entry has the type the checker gives it. `values`: for
// an element of an array, the values the tests have left.
//
// A write that ends a narrowing puts every value into `hidden`. A test removes the values
// it excludes. An assignment that the checker sees replaces the set by that of the value it
// stores: after `t = this.s` the checker takes `t` for what it believes `this.s` to be.

import type { HirExpr, HirNarrowExpr } from "../hir/nodes.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { DefId, LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { Context, FnInfo, WriteRecord } from "./alias-context.ts";
import { type FnResult, replay } from "./alias-flow.ts";
import type { Mark } from "./alias-marks.ts";
import type { Endings } from "./alias-narrow-endings.ts";
import { type Facts, factsOfTest, factsOfValue, type Source, sourcesOf, valuesOf, valuesOfLabels } from "./alias-narrow-facts.ts";
import { isAtOrBelow, type Place, type Places, prefixesOf, variableOf } from "./alias-narrow-places.ts";
import { absentIn, ALL, complement, includes, isNone, isWithin, join, meet, NONE, PRESENT, sameValues, type Values, valuesLeft } from "./alias-narrow-values.ts";

/** Why a place can have another value than the checker thinks. */
export type Reason =
  | { readonly kind: "write"; readonly write: WriteRecord; readonly place: Place }
  /** An operation ran that can run any code. */
  | { readonly kind: "unknown"; readonly span: Span; readonly place: Place }
  /** Each read runs a getter that can return another value. */
  | { readonly kind: "getter"; readonly def: DefId };

export interface Broken {
  readonly expr: HirNarrowExpr;
  readonly place: Place;
  readonly reason: Reason;
}

type Hidden = ReadonlyMap<Reason, Values>;
/** What a function starts with for the variables it captured. */
export type Entry = ReadonlyMap<Place, Hidden>;

const TRUSTED: Hidden = new Map();

/** A place as the code of one function or inline lambda reads it. */
interface Tracked {
  readonly owner: DefId;
  readonly place: Place;
}

interface FlowState {
  readonly hidden: Map<Tracked, Hidden>;
  readonly values: Map<Place, Values>;
}

/** What a write does to one place. */
interface End {
  readonly reason: Reason;
  readonly place: Place;
  /** The write matters only when this element can be absent. */
  readonly element: Place | null;
}

type Item =
  | { readonly kind: "end"; readonly ends: readonly End[] }
  /** `before`: the store of the assignment that the mark describes. Its value was read before it. */
  | { readonly kind: "mark"; readonly mark: Mark; readonly owner: DefId; readonly before: readonly Extract<Item, { readonly kind: "end" }>[] };

export class NarrowFlow {
  private readonly tracked: Tracked[] = [];
  private readonly elements = new Set<Place>();
  private readonly marks: readonly { readonly mark: Mark; readonly owner: DefId }[];

  constructor(
    private readonly context: Context,
    private readonly places: Places,
    private readonly endings: Endings,
    private readonly fn: FnInfo,
    private readonly result: FnResult,
  ) {
    this.marks = fn.body.blocks.flatMap(({ ops }) => ops.flatMap((op) => (op.kind === "mark" ? [op] : [])));
  }

  // What to track

  /** `captured`: the variables a lambda needs to know about when its function value is made. */
  collect(captured: (lambda: DefId) => readonly Place[]): void {
    for (const { mark, owner } of this.marks) {
      if (mark.kind === "narrow" && mark.expr.proof !== "assert") this.trackSources(owner, mark.expr.value);
      else if (mark.kind === "closure") for (const place of captured(mark.def)) this.track(owner, place);
    }
    for (const { place } of this.tracked) for (const prefix of prefixesOf(place)) if (prefix.step?.kind === "elem") this.elements.add(prefix);
  }

  /** The tracked variables of the functions around this one. */
  captured(): readonly Place[] {
    return this.tracked.flatMap(({ place }) => {
      const local = variableOf(place);
      return local === null || this.fn.body.owners.has(this.ownerOf(local)) ? [] : [place];
    });
  }

  private trackSources(owner: DefId, expr: HirExpr): void {
    for (const { place } of sourcesOf(this.context, this.places, expr)) this.track(owner, place);
  }

  private track(owner: DefId, place: Place): void {
    if (this.tracked.some((other) => other.owner === owner && other.place === place)) return;
    this.tracked.push({ owner, place });
    for (const { mark, owner: at } of this.marks) {
      if (mark.kind === "declare" && mark.value !== null && this.places.local(mark.local) === place) this.trackSources(at, mark.value);
      if (mark.kind === "assign" && mark.value !== null && at === owner && this.places.of(mark.place) === place) this.trackSources(at, mark.value);
      if (mark.kind === "enter" && mark.def === owner && this.isCaptured(mark.def, place)) this.track(at === owner ? this.parentOf(owner) : at, place);
    }
  }

  /** The place is a variable of a function around the lambda: the checker keeps what it knows when nothing assigns it later. */
  private isCaptured(lambda: DefId, place: Place): boolean {
    const local = variableOf(place);
    return local !== null && this.ownerOf(local) !== lambda;
  }

  private ownerOf(local: LocalId): DefId {
    return this.context.program.locals.get(local).owner;
  }

  private parentOf(id: DefId): DefId {
    const def = this.context.program.defs.get(id);
    return (def.kind === "fn" ? def.parent : null) ?? bug("a lambda has no function around it");
  }

  /** A variable that is never assigned keeps its value: only what it was initialised with can be wrong. */
  private isFixed(place: Place): boolean {
    const local = variableOf(place);
    return local !== null && !this.context.isAssigned(local);
  }

  // The flow

  run(entry: Entry): { readonly broken: readonly Broken[]; readonly entries: ReadonlyMap<DefId, Entry> } {
    const entries = new Map<DefId, Map<Place, Hidden>>();
    const broken: Broken[] = [];
    if (entry.size === 0 && this.tracked.every(({ place }) => this.isFixed(place))) return { broken, entries };
    const items = this.items();
    const first: FlowState = { hidden: new Map(), values: new Map() };
    for (const at of this.tracked) {
      const hidden = entry.get(at.place);
      if (hidden !== undefined && at.owner === this.fn.def.id) first.hidden.set(at, hidden);
    }
    const starts = new Map<number, FlowState>([[0, first]]);
    const pending = [0];
    for (let block = pending.pop(); block !== undefined; block = pending.pop()) {
      const state = copyOf(starts.get(block) ?? bug("a block has no state"));
      if (!this.passes(items.get(block) ?? [], state, null)) continue;
      for (const successor of this.fn.body.blocks[block]?.successors ?? []) {
        const known = starts.get(successor);
        const next = known === undefined ? copyOf(state) : joined(known, state);
        if (next === null) continue;
        starts.set(successor, next);
        if (!pending.includes(successor)) pending.push(successor);
      }
    }
    for (const [block, state] of starts) this.passes(items.get(block) ?? [], copyOf(state), { broken, entries });
    return { broken, entries };
  }

  /** The operations that matter here, by block. */
  private items(): ReadonlyMap<number, readonly Item[]> {
    const out = new Map<number, Item[]>();
    // How many items the store before the current operation has made.
    let stored = 0;
    const all = [...new Set(this.tracked.map(({ place }) => place)), ...this.elements];
    replay(this.context, this.fn, this.result.starts, ({ op, block, before, writes }) => {
      const items = out.get(block) ?? [];
      out.set(block, items);
      const known = items.length;
      const made = stored;
      if (op.kind !== "setIndex") stored = 0;
      if (op.kind === "mark") {
        const { mark, owner, span } = op;
        if (mark.kind === "unknown") items.push(this.unknown(span, all));
        else items.push({ kind: "mark", mark, owner, before: mark.kind === "assign" ? items.splice(known - made).filter((item) => item.kind === "end") : [] });
        return;
      }
      if (op.kind === "call" && op.call.targets.some((target) => this.endings.runsAnyCode(target))) items.push(this.unknown(op.span, all));
      for (const write of writes) {
        if (write.call?.demand != null) continue;
        if (write.path.root.kind === "opaque") {
          // A write of reactive state can run an effect at once.
          items.push(this.unknown(write.span, all));
          continue;
        }
        const ends = all.flatMap((place): End[] => {
          const ending = this.isFixed(place) ? { kind: "no" as const } : this.endings.of(place, write, before);
          return ending.kind === "no" ? [] : [{ reason: { kind: "write", write, place }, place, element: ending.kind === "absent" ? ending.element : null }];
        });
        if (ends.length > 0) items.push({ kind: "end", ends });
      }
      if (op.kind === "store") stored = items.length - known;
    });
    return out;
  }

  private unknown(span: Span, all: readonly Place[]): Extract<Item, { readonly kind: "end" }> {
    // A variable that is no cell is reached only by this function and the calls it makes.
    const ends = all.filter((place) => variableOf(place) === null || place.root?.kind === "cell").filter((place) => !this.isFixed(place));
    return { kind: "end", ends: ends.map((place) => ({ reason: { kind: "unknown", span, place }, place, element: null })) };
  }

  /** False when no execution gets through the items. */
  private passes(items: readonly Item[], state: FlowState, report: { readonly broken: Broken[]; readonly entries: Map<DefId, Map<Place, Hidden>> } | null): boolean {
    for (const item of items) {
      if (item.kind === "end") this.end(state, item);
      else if (!this.mark(state, item, report)) return false;
    }
    return true;
  }

  private end(state: FlowState, { ends }: Extract<Item, { readonly kind: "end" }>): void {
    // The elements are looked up before any of them changes.
    const ended = new Map(ends.filter(({ element }) => element === null || includes(state.values.get(element) ?? ALL, undefined)).map(({ place, reason }) => [place, reason]));
    for (const at of this.tracked) {
      const reason = ended.get(at.place);
      if (reason !== undefined) state.hidden.set(at, new Map([[reason, ALL]]));
    }
    for (const place of ended.keys()) state.values.delete(place);
  }

  private mark(state: FlowState, { mark, owner, before }: Extract<Item, { readonly kind: "mark" }>, report: { readonly broken: Broken[]; readonly entries: Map<DefId, Map<Place, Hidden>> } | null): boolean {
    const { context, places } = this;
    switch (mark.kind) {
      case "test":
        return this.learn(state, factsOfTest(context, places, mark.cond, mark.holds));
      case "case": {
        const labels = valuesOfLabels(context.types, mark.labels);
        if (labels === null) return true;
        return this.learn(state, factsOfValue(context, places, mark.scrutinee, mark.holds ? labels : complement(labels)));
      }
      case "presence": {
        // `??` tests the outer option of a type with two, and `??=` tests both: this holds for either.
        const values = mark.isPresent ? complement(absentIn(context.types, mark.expr.ty)) : complement(PRESENT);
        return this.learn(state, factsOfValue(context, places, mark.expr, values));
      }
      case "narrow":
        this.narrow(state, mark.expr, owner, report?.broken ?? null);
        return true;
      case "assign": {
        const place = places.of(mark.place);
        const value = this.valueAt(state, owner, mark.value, ALL);
        for (const item of before) this.end(state, item);
        if (place !== null) this.replace(state, place, value, (at) => at.owner === owner);
        return true;
      }
      case "declare": {
        const left = mark.isPayload && mark.value !== null ? complement(absentIn(context.types, mark.value.ty)) : ALL;
        this.replace(state, places.local(mark.local), this.valueAt(state, owner, mark.value, left), () => true);
        return true;
      }
      case "enter":
        this.enter(state, mark.def);
        return true;
      case "closure":
        if (report !== null) this.capture(state, mark.def, owner, report.entries);
        return true;
      case "unknown":
        return bug("an unknown operation is no mark here");
      default:
        return unreachable(mark, "mark");
    }
  }

  private learn(state: FlowState, facts: Facts | null): boolean {
    if (facts === null) return false;
    for (const [place, values] of facts) this.keep(state, place, values);
    return true;
  }

  private keep(state: FlowState, place: Place, left: Values): void {
    for (const at of this.tracked) {
      const hidden = at.place === place ? state.hidden.get(at) : undefined;
      if (hidden !== undefined) state.hidden.set(at, kept(hidden, left));
    }
    if (this.elements.has(place)) state.values.set(place, meet(state.values.get(place) ?? ALL, left));
  }

  private narrow(state: FlowState, expr: HirNarrowExpr, owner: DefId, broken: Broken[] | null): void {
    const { context, places } = this;
    const left = valuesLeft(context.types, expr);
    if (broken !== null && expr.proof !== "assert") {
      const possible = valuesOf(context, expr.value);
      for (const { place, keep } of sourcesOf(context, places, expr.value)) {
        for (const [reason, values] of this.hiddenAt(state, owner, place)) {
          if (!isWithin(meet(meet(values, keep), possible), left)) broken.push({ expr, place, reason });
        }
      }
    }
    const place = places.of(expr);
    if (place !== null) this.keep(state, place, left);
  }

  private hiddenAt(state: FlowState, owner: DefId, place: Place): Hidden {
    const getter = this.endings.unstableGetter(place);
    if (getter !== null) return new Map([[this.getterReason(getter), ALL]]);
    const at = this.tracked.find((other) => other.owner === owner && other.place === place);
    return (at === undefined ? undefined : state.hidden.get(at)) ?? TRUSTED;
  }

  private readonly getterReasons = new Map<DefId, Reason>();

  /** One reason per getter, so that two paths to a use give one report. */
  private getterReason(def: DefId): Reason {
    let reason = this.getterReasons.get(def);
    if (reason === undefined) this.getterReasons.set(def, (reason = { kind: "getter", def }));
    return reason;
  }

  /** What is known of the value of an expression. Null for a value the checker knows by its type. */
  private valueAt(state: FlowState, owner: DefId, value: HirExpr | null, left: Values): { readonly hidden: Hidden; readonly values: Values } {
    if (value === null) return { hidden: TRUSTED, values: ALL };
    const sources: readonly Source[] = sourcesOf(this.context, this.places, value);
    const hidden = sources.map(({ place, keep }) => kept(this.hiddenAt(state, owner, place), meet(keep, left))).reduce(merged, TRUSTED);
    return { hidden, values: meet(valuesOf(this.context, value), left) };
  }

  /** The place has a new value, which the code for which `isVisible` holds has seen; the places below it have those of their types. */
  private replace(state: FlowState, place: Place, { hidden, values }: { readonly hidden: Hidden; readonly values: Values }, isVisible: (at: Tracked) => boolean): void {
    for (const at of this.tracked) {
      if (!isVisible(at) || !isAtOrBelow(at.place, place)) continue;
      if (at.place === place && hidden.size > 0) state.hidden.set(at, hidden);
      else state.hidden.delete(at);
    }
    for (const element of this.elements) if (isAtOrBelow(element, place)) state.values.delete(element);
    if (this.elements.has(place)) state.values.set(place, values);
  }

  /** In a function the checker starts with the declared types, except for variables that are not assigned any more. */
  private enter(state: FlowState, def: DefId): void {
    for (const at of this.tracked) {
      if (at.owner !== def) continue;
      const around = this.isCaptured(def, at.place) ? this.hiddenAt(state, this.parentOf(def), at.place) : TRUSTED;
      if (around.size > 0) state.hidden.set(at, around);
      else state.hidden.delete(at);
    }
    const fn = this.context.program.defs.get(def);
    if (fn.kind === "fn") for (const { local } of fn.params) this.replace(state, this.places.local(local), { hidden: TRUSTED, values: ALL }, () => true);
  }

  private capture(state: FlowState, lambda: DefId, owner: DefId, entries: Map<DefId, Map<Place, Hidden>>): void {
    for (const at of this.tracked) {
      const hidden = at.owner === owner && variableOf(at.place) !== null ? state.hidden.get(at) : undefined;
      if (hidden === undefined) continue;
      const entry = entries.get(lambda) ?? new Map<Place, Hidden>();
      entries.set(lambda, entry);
      entry.set(at.place, merged(entry.get(at.place) ?? TRUSTED, hidden));
    }
  }
}

// ------------------------------------------------------------------------------------
// States
// ------------------------------------------------------------------------------------

function copyOf({ hidden, values }: FlowState): FlowState {
  return { hidden: new Map(hidden), values: new Map(values) };
}

/** Null when `other` adds nothing. */
function joined(state: FlowState, other: FlowState): FlowState | null {
  let isChanged = false;
  const next = copyOf(state);
  for (const [at, hidden] of other.hidden) {
    const own = state.hidden.get(at) ?? TRUSTED;
    const both = merged(own, hidden);
    if (sameHidden(own, both)) continue;
    next.hidden.set(at, both);
    isChanged = true;
  }
  for (const [place, values] of state.values) {
    const both = join(values, other.values.get(place) ?? ALL);
    if (sameValues(values, both)) continue;
    next.values.set(place, both);
    isChanged = true;
  }
  return isChanged ? next : null;
}

function merged(a: Hidden, b: Hidden): Hidden {
  const out = new Map(a);
  for (const [reason, values] of b) out.set(reason, join(out.get(reason) ?? NONE, values));
  return out;
}

function kept(hidden: Hidden, left: Values): Hidden {
  return new Map([...hidden].map(([reason, values]) => [reason, meet(values, left)] as const).filter(([, values]) => !isNone(values)));
}

function sameHidden(a: Hidden, b: Hidden): boolean {
  return a.size === b.size && [...a].every(([reason, values]) => sameValues(values, b.get(reason) ?? NONE));
}
