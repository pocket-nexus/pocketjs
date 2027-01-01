// What the operations of a function do to slots and names, in order, with the paths of the
// state each one runs in; and the question of the analysis about the future: is a slot read
// before it is overwritten?

import { bug, unreachable } from "../support/assert.ts";
import type { LocalId } from "../support/ids.ts";
import { afterAssignment, type Index } from "./alias-index.ts";
import type { Change } from "./alias-edits.ts";
import type { Body } from "./alias-ops.ts";
import { contains, isExactPath, mapIndices, type Path, type PathSpace, relate, type Root, samePath } from "./alias-paths.ts";
import { changedPath } from "./alias-state.ts";

export type Event =
  | { readonly kind: "read"; readonly path: Path }
  /** A callee can read every variable that outlives a call. */
  | { readonly kind: "readOuter" }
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

/** How often the search passes a block with new positions before it assumes a read. */
const ROUNDS = 6;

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

  private at(block: number): Event[] {
    return this.blocks[block] ?? bug("a block is missing");
  }

  /**
   * Whether the value a slot has at the position is read later. With `whole` a read of any
   * part of the variable counts, as long as the slot has not been overwritten: both names
   * are then in use, which is what the rule for a shared object asks.
   */
  slot(path: Path, from: Position, whole: boolean): Future {
    return this.search(from, path, (at, event): Path | Future => {
      switch (event.kind) {
        case "read":
          return (whole ? at.root === event.path.root : relate(at, event.path) !== null) ? "read" : at;
        case "readOuter":
          return isOuter(at.root) ? "read" : at;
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
    }, (at) => this.atExit(at.root), samePath);
  }

  /** Whether the place a binding alias names at the position is used through it later. */
  alias(local: LocalId, from: Position): boolean {
    const future = this.search<true>(from, true, (at, event) => (event.kind === "use" && event.local === local ? "read" : event.kind === "bind" && event.local === local ? "unread" : at), () => "unread", () => true);
    return future === "read";
  }

  private search<T extends Path | true>(from: Position, start: T, pass: (at: T, event: Event) => T | Future, atExit: (at: T) => Future, same: (a: T, b: T) => boolean): Future {
    const seen = new Map<number, T[]>();
    const pending: { readonly position: Position; readonly at: T }[] = [{ position: from, at: start }];
    let result: Future = "unread";
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const { block, event } = next.position;
      let at: T | Future = next.at;
      const events = this.at(block);
      for (let i = event; i < events.length && typeof at !== "string"; i++) at = pass(at, events[i] ?? bug("an event is missing"));
      if (typeof at !== "string" && block === this.body.exit) at = atExit(at);
      if (at === "read") return "read";
      if (at === "caller") result = "caller";
      if (typeof at === "string") continue;
      for (const successor of this.body.blocks[block]?.successors ?? []) {
        const before = seen.get(successor) ?? [];
        const state: T = at;
        if (before.some((other) => same(other, state))) continue;
        if (before.length === ROUNDS) return "read";
        seen.set(successor, [...before, state]);
        pending.push({ position: { block: successor, event: 0 }, at: state });
      }
    }
    return result;
  }
}

/** A root that other functions reach by themselves. */
export function isOuter({ kind }: Root): boolean {
  return kind === "global" || kind === "cell" || kind === "opaque" || kind === "foreign";
}
