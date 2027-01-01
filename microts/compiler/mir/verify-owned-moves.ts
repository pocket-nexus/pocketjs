// What has moved is gone: a forward problem over the places that are empty.

import type { MirLocalId } from "../support/ids.ts";
import { containsPlace, samePlace } from "./dataflow-places.ts";
import { solveForward } from "./dataflow.ts";
import type { MirBlock, MirStmt, Place } from "./nodes.ts";
import { placesOverlap } from "./place.ts";
import type { OwnedContext } from "./verify-owned-report.ts";
import { type OwnedNames, payloadStep } from "./verify-owned-names.ts";
import { bindsOf, forEachDeclaredLocal, forEachPlace, forEachStmt } from "./walk.ts";

interface Empty {
  places: Place[];
}

export function checkMoves(cx: OwnedContext, names: OwnedNames): void {
  const { fn, body } = names;
  const flow = solveForward<Empty>(body, {
    start: () => ({ places: [] }),
    copy: ({ places }) => ({ places: [...places] }),
    join: (into, from) => {
      const added = from.places.filter((place) => !into.places.some((known) => samePlace(known, place)));
      into.places.push(...added);
      return added.length > 0;
    },
    stmt: (stmt, state) => void step(cx, names, stmt, state),
    enter: (stmt, block, state) => {
      forEachDeclaredLocal(stmt, (local) => forget(state, local));
      for (const place of takenBy(cx, names, stmt, block)) state.places.push(place);
    },
  });
  forEachStmt(body, (stmt) => {
    const before = flow.before(stmt);
    const problem = before === undefined ? null : step(cx, names, stmt, { places: [...before.places] });
    if (problem !== null) cx.report("owned-use-after-move", problem, fn, stmt);
  });
}

/** Applies the statement to the state. Returns what is wrong with it. */
function step(cx: OwnedContext, names: OwnedNames, stmt: MirStmt, state: Empty): string | null {
  let problem: string | null = null;
  forEachPlace(stmt, names.fn, (place, access) => {
    const at = names.storage(place);
    if (access === "write") {
      if (state.places.some((empty) => empty.proj.length < at.proj.length && containsPlace(empty, at))) problem ??= "a part is stored in a value that has moved";
      state.places = state.places.filter((empty) => !containsPlace(at, empty));
      return;
    }
    if (state.places.some((empty) => placesOverlap(empty, at))) problem ??= "the statement uses a value that has moved";
    if (access === "move") state.places.push(at);
  });
  if (stmt.kind === "let") forget(state, stmt.local);
  if (stmt.kind === "unwrap") {
    for (const { local } of stmt.binds) forget(state, local);
    state.places.push(...takenBy(cx, names, stmt, null));
  }
  return problem;
}

function forget(state: Empty, local: MirLocalId): void {
  state.places = state.places.filter(({ base }) => base.kind !== "local" || base.local !== local);
}

/** The parts that value locals take out of a matched place, for one arm of a `match`. */
function takenBy(cx: OwnedContext, { fn }: OwnedNames, stmt: MirStmt, block: MirBlock | null): readonly Place[] {
  if (stmt.kind !== "match" && stmt.kind !== "unwrap") return [];
  const [place, pattern, binds] =
    stmt.kind === "unwrap" ? [stmt.place, stmt.pattern, bindsOf(stmt)] : [stmt.scrutinee, stmt.arms.find(({ body }) => body === block)?.pattern, stmt.arms.find(({ body }) => body === block)?.binds ?? []];
  return binds.flatMap(({ local, field }) => {
    const { binding, ty } = fn.locals.get(local);
    const part = pattern === undefined ? null : payloadStep(pattern, field);
    return binding !== "value" || cx.isCopy(ty) || part === null ? [] : [{ base: place.base, proj: [...place.proj, part], ty }];
  });
}
