// What the operations of a function do to slots and names, in order, with the paths of the
// state each one runs in; and the question of the analysis about the future: is a slot read
// before it is overwritten?

import { bug, unreachable } from "../support/assert.ts";
import type { LocalId } from "../support/ids.ts";
import { afterAssignment, type Index } from "./alias-index.ts";
import type { Change } from "./alias-edits.ts";
import type { Body } from "./alias-ops.ts";
import type { PathSpace } from "./alias-path-space.ts";
import { contains, isExactPath, mapIndices, mergePaths, type Path, relate, type Root, standsFor } from "./alias-paths.ts";
import { changedPath } from "./alias-moves.ts";

export type Event =
  /** `isPart`: a callee reads what is at the path, and the rest of the variable is not in use. */
  | { readonly kind: "read"; readonly path: Path; readonly isPart: boolean }
  /** A callee gets the place: an object has to be there, and the reads of the callee are events of their own. */
  | { readonly kind: "pass"; readonly path: Path }
  /**
   * The object at the path is written, so each slot at or above the path is used to find it: a
   * value that was taken out of one left nothing to write to, and an old value in one leads to
   * another object.
   */
  | { readonly kind: "into"; readonly path: Path }
  /** A function of the program runs. What it reads of the objects of this one are events of their own. */
  | { readonly kind: "call" }
  /** The place a binding alias names is used through it. */
  | { readonly kind: "use"; readonly local: LocalId }
  | { readonly kind: "bind"; readonly local: LocalId }
  | { readonly kind: "replace"; readonly path: Path }
  /** The value of a temporary moves into a slot. */
  | { readonly kind: "rename"; readonly temporary: Root; readonly to: Path }
  | { readonly kind: "index"; readonly local: LocalId; readonly value: Index }
  | { readonly kind: "change"; readonly array: Path; readonly change: Change };

export interface Position {
  readonly block: number;
  /** The first event that is still to come. */
  readonly event: number;
}

export type Future =
  | "read"
  /** Nothing in the function reads the slot, and it belongs to the caller. */
  | "caller"
  | "unread";

/**
 * What a question about a slot asks. "value": whether the value it has is used again, so that
 * it has to stay there. "sharing": whether the name is in use, which any read of a part of the
 * variable shows as long as the slot has not been overwritten, and so does a write of an object
 * that is reached through the slot: an object that is written must have no other name in use.
 */
export type Question = "value" | "sharing";

/** The places a slot can be in when the function returns, and whether something reads it before. */
interface Search<T> {
  readonly future: Future;
  /** What is left at the end of the function of what belongs to the caller. */
  readonly exits: readonly T[];
}

/**
 * From this number of different positions at one block on, the search joins them: each
 * alternative of a branch can move the slot by another number of elements, and the blocks
 * after many branches in a row would be followed once per combination. What is lost is which
 * positions between the joined ones the slot does not have.
 */
const MANY_STATES = 8;

export class EventLog {
  private readonly blocks: Event[][];

  constructor(
    private readonly body: Body,
    private readonly paths: PathSpace,
    /** What becomes of a root when the function returns. */
    private readonly atExit: (root: Root) => Future,
  ) {
    this.blocks = body.blocks.map(() => []);
  }

  add(block: number, event: Event): void {
    this.at(block).push(event);
  }

  next(block: number): Position {
    return { block, event: this.at(block).length };
  }

  /** What was added to the block of the position after it. */
  since({ block, event }: Position): readonly Event[] {
    return this.at(block).slice(event);
  }

  /** The paths that are read, or passed on, by the function itself or by what it calls. */
  used(kind: "read" | "pass"): readonly Path[] {
    return this.blocks.flatMap((events) => events.flatMap((event) => (event.kind === kind ? [event.path] : [])));
  }

  private at(block: number): Event[] {
    return this.blocks[block] ?? bug("a block is missing");
  }

  /** Whether the value a slot has at the position is read before it is overwritten or removed. */
  slot(path: Path, from: Position, question: Question): Future {
    return this.follow(path, from, question, null).future;
  }

  /**
   * The same for the executions in which the event at `without`, which is in the block of
   * `from` and after it, does not happen. A loop that comes back to the block meets it.
   */
  slotWithout(path: Path, from: Position, without: Position): Future {
    return this.follow(path, from, "value", without).future;
  }

  /** The places the slot has when the function returns, where it belongs to the caller. */
  atReturn(path: Path, from: Position): readonly Path[] {
    return this.follow(path, from, "sharing", null).exits;
  }

  private follow(path: Path, from: Position, question: Question, without: Position | null): Search<Path> {
    const pass = (at: Path, event: Event): Path | Future => {
      switch (event.kind) {
        case "read":
          return (question === "sharing" && !event.isPart ? at.root === event.path.root : relate(at, event.path) !== null) ? "read" : at;
        case "pass":
          return question === "value" && relate(at, event.path) !== null ? "read" : at;
        case "into":
          return relate(at, event.path)?.above != null ? "read" : at;
        case "call":
          return at.root.kind === "opaque" ? "read" : at;
        case "use":
        case "bind":
          return at;
        case "replace":
          return isExactPath(event.path) && contains(event.path, at) ? "unread" : at;
        case "rename":
          return at.root === event.temporary ? this.paths.extend(event.to, at) : at;
        case "index":
          return mapIndices(at, (index) => afterAssignment(index, event.local, event.value));
        case "change":
          return changedPath(at, event.array, event.change) ?? "unread";
        default:
          return unreachable(event, "event");
      }
    };
    return this.search(from, without, path, pass, (at) => this.atExit(at.root), standsFor, (a, b) => mergePaths(a, b, true));
  }

  /** Whether the place a binding alias names at the position is used through it later. */
  alias(local: LocalId, from: Position): boolean {
    const pass = (at: true, event: Event): true | Future => (event.kind === "use" && event.local === local ? "read" : event.kind === "bind" && event.local === local ? "unread" : at);
    return this.search<true>(from, null, true, pass, () => "unread", () => true, () => true).future === "read";
  }

  /**
   * Follows a slot along every path. `covers`: the first slot stands for the second one, which
   * is not followed then: all that it can find is found from the first one. `merge` gives one slot for two that differ in
   * positions only. It stands for both, so following it instead can find a read that is
   * none and misses no read. At the head of a loop its bounds go to infinity when they
   * move, so the search ends whatever the loop does to the positions.
   */
  private search<T extends Path | true>(from: Position, without: Position | null, start: T, pass: (at: T, event: Event) => T | Future, atExit: (at: T) => Future, covers: (a: T, b: T) => boolean, merge: (a: T, b: T) => T | null): Search<T> {
    const seen = new Map<number, T[]>();
    const pending: { readonly position: Position; readonly at: T }[] = [{ position: from, at: start }];
    const exits: T[] = [];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const { block, event } = next.position;
      let at: T | Future = next.at;
      const events = this.at(block);
      for (let i = event; i < events.length && typeof at !== "string"; i++) {
        if (next.position !== from || without?.block !== block || without.event !== i) at = pass(at, events[i] ?? bug("an event is missing"));
      }
      if (typeof at !== "string" && block === this.body.exit) {
        const future = atExit(at);
        if (future === "caller") exits.push(at);
        at = future;
      }
      if (at === "read") return { future: "read", exits: [] };
      if (typeof at === "string") continue;
      for (const successor of this.body.blocks[block]?.successors ?? []) {
        const state = this.arrive(seen, successor, at, covers, merge);
        if (state !== null) pending.push({ position: { block: successor, event: 0 }, at: state });
      }
    }
    return { future: exits.length > 0 ? "caller" : "unread", exits };
  }

  /** What to follow from the start of a block; null when it has been followed already. */
  private arrive<T>(seen: Map<number, T[]>, block: number, state: T, covers: (a: T, b: T) => boolean, merge: (a: T, b: T) => T | null): T | null {
    const before = seen.get(block) ?? [];
    if (before.some((other) => covers(other, state))) return null;
    const isJoined = this.body.blocks[block]?.loopHead === true || before.length >= MANY_STATES;
    for (const [i, other] of isJoined ? before.entries() : []) {
      const joined = merge(other, state);
      if (joined === null) continue;
      before[i] = joined;
      return joined;
    }
    seen.set(block, [...before, state]);
    return state;
  }
}
