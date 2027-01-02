/**
 * The bound functions of one request for an instance, in the form that identifies it.
 *
 * A bound lambda contains the functions bound to the parameters it captures, and two lambdas
 * can capture one of them: the functions of a request are a graph with shared parts, and
 * written out as a tree they are exponential in the depth. Each distinct function is one entry,
 * and the entries refer to each other by number.
 */

import { bug } from "../support/assert.ts";
import type { DefId, Id, LocalId } from "../support/ids.ts";
import { Interner } from "../support/intern.ts";
import { type Words, wordOps } from "../types/keys.ts";
import type { Arg, BoundFn, VarBinding } from "./binding.ts";

/** One captured variable of a request. */
export interface Slot {
  readonly binding: Arg;
  /** A source variable it is captured as; gives the name and the type. */
  readonly local: LocalId;
  /** Some lambda writes the variable, or needs to see it written. */
  written: boolean;
}

type EntryId = Id<"BoundEntry">;

export class BoundKey {
  /** In the order in which the functions mention the variables first. */
  readonly slots: Slot[] = [];
  /** The position of each variable of the calling function among the slots. */
  readonly slotOf = new Map<VarBinding, number>();
  private readonly entries = new Interner<Words, EntryId>(wordOps);
  private readonly known = new Map<BoundFn, EntryId>();

  /** `writes` says whether the code of a lambda reaches a captured variable through a "mut" parameter. */
  constructor(private readonly writes: (lambda: DefId, local: LocalId) => boolean) {}

  /** Enters a function with everything it captures. Equal functions have one number. */
  enter(fn: BoundFn): EntryId {
    const known = this.known.get(fn);
    if (known !== undefined) return known;
    const id = this.entries.intern(this.entry(fn));
    this.known.set(fn, id);
    return id;
  }

  /** Every entry. The numbers follow from the entries, so equal requests have equal words. */
  words(): Words {
    return [this.entries.size, ...[...this.entries.entries()].flatMap(([, entry]) => entry)];
  }

  private entry(fn: BoundFn): Words {
    if (fn.kind === "function") return [0, fn.def];
    return [1, fn.def, fn.captures.length, ...fn.captures.flatMap(({ local, binding }) => (binding.kind === "static" ? [1, this.enter(binding.fn)] : [0, this.slot(fn.def, local, binding)]))];
  }

  private slot(lambda: DefId, local: LocalId, binding: Arg): number {
    let index = this.slotOf.get(binding);
    if (index === undefined) {
      index = this.slots.push({ binding, local, written: false }) - 1;
      this.slotOf.set(binding, index);
    }
    const slot = this.slots[index] ?? bug("a captured variable without a slot");
    slot.written ||= this.writes(lambda, local);
    return index;
  }
}
