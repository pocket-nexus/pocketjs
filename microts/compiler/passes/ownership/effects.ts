/**
 * What a function and the functions it calls do to the application state and to the
 * places they are lent, by place. A capability in `MirFn.caps` covers the whole storage
 * of a unit; here a call that writes one cell is told from one that writes another.
 */

import type { FnId, MirLocalId } from "../../support/ids.ts";
import { containsPlace, forgetIndices, writtenAlike } from "../../mir/dataflow-places.ts";
import type { MirFn, Place } from "../../mir/nodes.ts";
import { calledFns, forEachStmt } from "../../mir/visit.ts";
import { accessesOf } from "./access.ts";
import { Aliases } from "./alias.ts";
import { bodyOf, type OwnershipContext } from "./context.ts";

/**
 * An index operand that is no constant means nothing in another function, so the position
 * is an unknown one.
 */
export interface StateEffect {
  /** What the function needs the content of. A write of a part needs the other parts. */
  readonly reads: readonly Place[];
  readonly writes: readonly Place[];
}

/** A place the function lends to another for writing. */
interface PassedOn {
  readonly place: Place;
  readonly callee: FnId;
  readonly param: number;
}

/** The effects of the statements of one function, and what it leaves to the functions it calls. */
interface Direct {
  readonly reads: readonly Place[];
  /** Rooted at a capability or at a parameter that names a place. */
  readonly writes: readonly Place[];
  readonly passed: readonly PassedOn[];
  readonly params: readonly MirLocalId[];
  readonly callees: readonly FnId[];
}

/** A function that lends a part of its parameter to itself writes at any depth. Past this many steps the whole counts as written. */
const DEPTH = 8;

export class CallEffects {
  private readonly direct = new Map<FnId, Direct>();
  private readonly all = new Map<FnId, StateEffect>();

  constructor(private readonly cx: OwnershipContext) {}

  /** Records the function as it is at the moment; later rewrites keep what it does. */
  add(fn: MirFn): void {
    this.direct.set(fn.id, this.collect(fn));
    this.all.clear();
  }

  /** What the function does through its parameters is not included: the caller has the argument as a place of its own. */
  of(id: FnId): StateEffect {
    let all = this.all.get(id);
    if (all === undefined) {
      const reached = new Set([id]);
      // The iteration visits the functions that are added while it runs.
      for (const fn of reached) for (const callee of this.direct.get(fn)?.callees ?? []) reached.add(callee);
      const direct = [...reached].flatMap((fn) => this.direct.get(fn) ?? []);
      const lent = direct.flatMap(({ passed }) => passed).flatMap(({ place, callee, param }) => this.written(callee, param, place));
      const inState = (places: readonly Place[]) => outermost(places.filter(({ base }) => base.kind === "cap"));
      all = { reads: inState(direct.flatMap(({ reads }) => reads)), writes: inState([...direct.flatMap(({ writes }) => writes), ...lent]) };
      this.all.set(id, all);
    }
    return all;
  }

  /** What the function writes of the place it is lent for the parameter. */
  written(id: FnId, param: number, place: Place): readonly Place[] {
    const found: Place[] = [];
    const seen: { readonly id: FnId; readonly param: number; readonly place: Place }[] = [];
    const visit = (fn: FnId, position: number, at: Place) => {
      if (seen.some((other) => other.id === fn && other.param === position && writtenAlike(other.place, at))) return;
      seen.push({ id: fn, param: position, place: at });
      const direct = this.direct.get(fn);
      const local = direct?.params[position];
      if (direct === undefined || local === undefined || at.proj.length > place.proj.length + DEPTH) return void found.push(at);
      const below = ({ base, proj, ty }: Place): readonly Place[] => (base.kind === "local" && base.local === local ? [{ base: at.base, proj: [...at.proj, ...proj], ty }] : []);
      found.push(...direct.writes.flatMap(below));
      for (const passed of direct.passed) for (const inner of below(passed.place)) visit(passed.callee, passed.param, inner);
    };
    visit(id, param, place);
    return outermost(found);
  }

  private collect(fn: MirFn): Direct {
    const body = bodyOf(fn);
    const reads: Place[] = [];
    const writes: Place[] = [];
    const passed: PassedOn[] = [];
    const direct: Direct = { reads, writes, passed, params: fn.params, callees: [...calledFns(fn)] };
    // What a function without a body does to an argument is not known.
    if (body === null) return { ...direct, params: [] };
    const aliases = new Aliases(this.cx, body);
    forEachStmt(body.block, (stmt) => {
      for (const { storage, effect, creates, lentTo } of accessesOf(this.cx, body, aliases, stmt)) {
        const { place } = storage;
        // The uses of a reference are accesses of their own.
        if (place.base.kind === "static" || (stmt.kind === "let" && creates.length > 0)) continue;
        const known = forgetIndices(place, (operand) => operand.kind !== "const");
        if (effect !== "write") reads.push(known);
        else if (place.proj.length > 0 && place.proj.at(-1)?.kind !== "cell") reads.push({ ...known, proj: known.proj.slice(0, -1) });
        if (effect === "update" && lentTo !== null) passed.push({ place: known, callee: lentTo.callee, param: lentTo.param });
        else if (effect === "write" || effect === "update") writes.push(known);
      }
    });
    return direct;
  }
}

/** Without the places that are part of another one in the list. */
function outermost(places: readonly Place[]): readonly Place[] {
  const kept: Place[] = [];
  for (const place of places.toSorted((a, b) => a.proj.length - b.proj.length)) {
    if (!kept.some((other) => writtenAlike(other, place) || containsPlace(other, place))) kept.push(place);
  }
  return kept;
}
