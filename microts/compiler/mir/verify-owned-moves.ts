// What has moved is gone: a forward problem over the places that are empty.

import type { MirLocalId } from "../support/ids.ts";
import { BitTree } from "./bit-tree.ts";
import { containsPlace } from "./dataflow-places.ts";
import { solveForward } from "./dataflow.ts";
import type { MirBlock, MirStmt, Place } from "./nodes.ts";
import { PlaceTree } from "./place-tree.ts";
import type { OwnedContext } from "./verify-owned-report.ts";
import { type OwnedNames, payloadStep } from "./verify-owned-names.ts";
import { bindsOf, forEachDeclaredLocal, forEachPlace, forEachStmt } from "./walk.ts";

/** A place that is empty at some point of the function. */
interface Left {
  readonly place: Place;
  readonly index: number;
}

/** The empty places, by number. */
type Empty = BitTree;

/** Every place a statement of the function moves out of. */
class Moves {
  readonly all: Left[] = [];
  private readonly tree = new PlaceTree<Left>();

  constructor(cx: OwnedContext, names: OwnedNames) {
    forEachStmt(names.body, (stmt) => {
      forEachPlace(stmt, names.fn, (place, access) => void (access === "move" && this.add(names.storage(place))));
      if (stmt.kind === "unwrap") for (const place of takenBy(cx, names, stmt, null)) this.add(place);
      if (stmt.kind === "match") for (const { body } of stmt.arms) for (const place of takenBy(cx, names, stmt, body)) this.add(place);
    });
  }

  leave(state: Empty, place: Place): void {
    for (const { index } of this.tree.at(place)) state.set(index);
  }

  /** The empty places that may share storage with the place. */
  near(state: Empty, place: Place): readonly Left[] {
    return state.isEmpty ? [] : this.tree.overlapping(place).filter(({ index }) => state.has(index));
  }

  forget(state: Empty, local: MirLocalId): void {
    for (const { index } of this.tree.below(local)) state.clear(index);
  }

  private add(place: Place): void {
    if (this.tree.at(place).length > 0) return;
    const left = { place, index: this.all.length };
    this.all.push(left);
    this.tree.add(place, left);
  }
}

export function checkMoves(cx: OwnedContext, names: OwnedNames): void {
  const { fn, body } = names;
  const moves = new Moves(cx, names);
  if (moves.all.length === 0) return;
  const flow = solveForward<Empty>(body, {
    start: () => new BitTree(moves.all.length),
    copy: (state) => state.clone(),
    join: (into, from) => into.unionWith(from),
    stmt: (stmt, state) => void step(cx, names, moves, stmt, state),
    enter: (stmt, block, state) => {
      forEachDeclaredLocal(stmt, (local) => moves.forget(state, local));
      for (const place of takenBy(cx, names, stmt, block)) moves.leave(state, place);
    },
  });
  forEachStmt(body, (stmt) => {
    const before = flow.before(stmt);
    const problem = before === undefined ? null : step(cx, names, moves, stmt, before.clone());
    if (problem !== null) cx.report("owned-use-after-move", problem, fn, stmt);
  });
}

/** Applies the statement to the state. Returns what is wrong with it. */
function step(cx: OwnedContext, names: OwnedNames, moves: Moves, stmt: MirStmt, state: Empty): string | null {
  let problem: string | null = null;
  forEachPlace(stmt, names.fn, (place, access) => {
    // Nothing is stored. What is below the local afterwards is not its own, and the borrow rules keep it there.
    if (access === "name") return;
    const at = names.storage(place);
    const near = moves.near(state, at);
    if (access === "write") {
      if (near.some(({ place: empty }) => empty.proj.length < at.proj.length && containsPlace(empty, at))) problem ??= "a part is stored in a value that has moved";
      for (const { place: empty, index } of near) if (containsPlace(at, empty)) state.clear(index);
      return;
    }
    if (near.length > 0) problem ??= "the statement uses a value that has moved";
    if (access === "move") moves.leave(state, at);
  });
  if (stmt.kind === "let") moves.forget(state, stmt.local);
  if (stmt.kind === "unwrap") {
    for (const { local } of stmt.binds) moves.forget(state, local);
    for (const place of takenBy(cx, names, stmt, null)) moves.leave(state, place);
  }
  return problem;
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
