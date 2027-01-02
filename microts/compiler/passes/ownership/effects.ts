/**
 * What a function and the functions it calls do to the application state and to the
 * places they are lent, by place. A capability in `MirFn.caps` covers the whole storage
 * of a unit; here a call that writes one cell is told from one that writes another.
 */

import type { FnId } from "../../support/ids.ts";
import { type Graph, stronglyConnectedComponents } from "../../support/graph.ts";
import { forgetIndices } from "../../mir/dataflow-places.ts";
import type { MirFn, Place } from "../../mir/nodes.ts";
import { type PassedOn, PartUses, type PlaceUses } from "../../mir/part-uses.ts";
import { PlaceTree } from "../../mir/place-tree.ts";
import { calledFns, forEachStmt, rvalueOf } from "../../mir/visit.ts";
import { accessesOf } from "./access.ts";
import { Aliases } from "./alias.ts";
import { bodyOf, type OwnershipContext, rootLocal } from "./context.ts";

/**
 * An index operand that is no constant means nothing in another function, so the position
 * is an unknown one.
 */
export interface StateEffect {
  /** What the function needs the content of. A write of a part needs the other parts. */
  readonly reads: readonly Place[];
  readonly writes: PlaceUses;
  /** What the function reads or writes itself. What is around a part it writes is not among it. */
  readonly touches: readonly Place[];
}

interface ParamEffect {
  readonly written: PlaceUses;
  readonly used: PlaceUses;
}

/** The effects of the statements of one function, and what it leaves to the functions it calls. */
interface Direct {
  readonly reads: readonly Place[];
  /** What is around each part that is written. */
  readonly around: readonly Place[];
  /** Rooted at a capability or at a parameter that names a place. */
  readonly writes: PlaceUses;
  /** By the position of the parameter. */
  readonly params: readonly ParamEffect[];
  readonly callees: readonly FnId[];
}

export class CallEffects {
  private readonly direct = new Map<FnId, Direct>();
  private readonly all = new Map<FnId, StateEffect>();
  private readonly written: PartUses;
  private readonly used: PartUses;

  constructor(private readonly cx: OwnershipContext) {
    const count = (work: number) => cx.work.count(work);
    this.written = new PartUses((fn, param) => this.direct.get(fn)?.params[param]?.written ?? null, count);
    this.used = new PartUses((fn, param) => this.direct.get(fn)?.params[param]?.used ?? null, count);
  }

  /** Records the function as it is at the moment; later rewrites keep what it does. What calls a new function is recorded before the effects of either are asked for. */
  add(fn: MirFn): void {
    if (this.direct.has(fn.id)) this.all.clear();
    this.direct.set(fn.id, this.collect(fn));
  }

  /** What the function does through its parameters is not included: the caller has the argument as a place of its own. */
  of(id: FnId): StateEffect {
    return this.all.get(id) ?? this.solve(id);
  }

  /** The functions of a cycle reach each other, so they have the effects of all of them. */
  private solve(id: FnId): StateEffect {
    const open = [id];
    const numbers = new Map([[id, 0]]);
    const edges: number[][] = [];
    // The iteration visits the functions that are added while it runs.
    for (const fn of open) {
      const next: number[] = [];
      for (const callee of this.direct.get(fn)?.callees ?? []) {
        if (this.all.has(callee)) continue;
        if (!numbers.has(callee)) numbers.set(callee, open.push(callee) - 1);
        next.push(numbers.get(callee) ?? 0);
      }
      edges.push(next);
    }
    this.cx.work.count(open.length);
    const graph: Graph<number> = { size: open.length, successors: (i) => edges[i] ?? [] };
    for (const { nodes } of stronglyConnectedComponents(graph)) {
      const members = nodes.flatMap((i) => open[i] ?? []);
      const direct = members.flatMap((fn) => this.direct.get(fn) ?? []);
      const called = [...new Set(direct.flatMap(({ callees }) => callees))].flatMap((callee) => this.all.get(callee) ?? []);
      const read = direct.flatMap((each) => each.reads).filter(isState);
      const reads = [...read, ...direct.flatMap((each) => each.around).filter(isState), ...called.flatMap((each) => each.reads)];
      const written = [...direct, ...called].map((each) => each.writes);
      const writes = written.flatMap(({ places }) => places).filter(isState);
      const passed = written.flatMap((each) => each.passed).filter(({ place }) => isState(place));
      this.cx.work.count(reads.length + writes.length + passed.length);
      // A place that is lent is among `read`.
      const effect = {
        reads: outermost(reads),
        writes: { places: outermost(writes), passed: unlike(passed) },
        touches: outermost([...read, ...writes, ...called.flatMap((each) => each.touches)]),
      };
      for (const fn of members) this.all.set(fn, effect);
    }
    return this.all.get(id) ?? { reads: [], writes: { places: [], passed: [] }, touches: [] };
  }

  /** The function, or one it calls, writes the place as a part of the state. */
  writesState(id: FnId, place: Place): boolean {
    return this.written.meets(this.of(id).writes, place);
  }

  /** The function writes the place, which may share storage with `lent`, through the parameter that is lent. */
  writesLent(lent: PassedOn, place: Place): boolean {
    return this.written.meets({ places: [], passed: [lent] }, place);
  }

  /** The same for a place the function reads or writes. */
  usesLent(lent: PassedOn, place: Place): boolean {
    return this.used.meets({ places: [], passed: [lent] }, place);
  }

  private collect(fn: MirFn): Direct {
    const body = bodyOf(fn);
    const reads: Place[] = [];
    const around: Place[] = [];
    const writes: Place[] = [];
    const passed: PassedOn[] = [];
    const callees = [...calledFns(fn)];
    // What a function without a body does to an argument is not known.
    if (body === null) return { reads, around, writes: { places: writes, passed }, params: [], callees };
    const params = new Map(fn.params.map((local) => [local, { written: { places: [] as Place[], passed: [] as PassedOn[] }, used: { places: [] as Place[], passed: [] as PassedOn[] } }]));
    const ofParam = (place: Place) => {
      const root = rootLocal(place);
      return root === null ? undefined : params.get(root);
    };
    const aliases = new Aliases(this.cx, body);
    forEachStmt(body.block, (stmt) => {
      this.cx.work.count(1);
      for (const { storage, effect, creates, lentTo } of accessesOf(this.cx, body, aliases, stmt)) {
        const { place } = storage;
        // The uses of a reference are accesses of their own.
        if (place.base.kind === "static" || (rvalueOf(stmt)?.kind === "ref" && creates.length > 0)) continue;
        const known = forgetIndices(place, (operand) => operand.kind !== "const");
        if (effect !== "write") reads.push(known);
        else if (place.proj.length > 0 && place.proj.at(-1)?.kind !== "cell") around.push({ ...known, proj: known.proj.slice(0, -1) });
        const lent = lentTo === null ? null : { place: known, callee: lentTo.callee, param: lentTo.param };
        const param = ofParam(known);
        if (lent === null) param?.used.places.push(known);
        else param?.used.passed.push(lent);
        if (effect === "update" && lent !== null) {
          passed.push(lent);
          param?.written.passed.push(lent);
        } else if (effect === "write" || effect === "update") {
          writes.push(known);
          param?.written.places.push(known);
        }
      }
    });
    return { reads, around, writes: { places: writes, passed }, params: fn.params.flatMap((local) => params.get(local) ?? []), callees };
  }
}

/** The place is in the state of the application. */
function isState({ base }: Place): boolean {
  return base.kind === "cap";
}

/** Without the places that are part of another one in the list. */
function outermost(places: readonly Place[]): readonly Place[] {
  const kept = new PlaceTree<Place>();
  return places
    .toSorted((a, b) => a.proj.length - b.proj.length)
    .filter((place) => {
      if (kept.around(place)) return false;
      kept.add(place, place);
      return true;
    });
}

/** Without the repetitions. */
function unlike(passed: readonly PassedOn[]): readonly PassedOn[] {
  const kept = new PlaceTree<PassedOn>();
  return passed.filter((lent) => {
    if (kept.at(lent.place).some(({ callee, param }) => callee === lent.callee && param === lent.param)) return false;
    kept.add(lent.place, lent);
    return true;
  });
}
