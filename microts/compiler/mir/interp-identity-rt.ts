// What a runtime operation reads of its operands, for the identity check.

import { unreachable } from "../support/assert.ts";
import type { Identity } from "./interp-identity.ts";
import { Filling } from "./interp-identity-copy.ts";
import { arg } from "./interp-rt/op.ts";
import { expectIndex, type Value } from "./interp-value.ts";
import { type RtOp, rtParamMode } from "./rtops.ts";

type Reads =
  /** The value is passed on or stored. */
  | "none"
  | "length"
  /** Every element, each of which is passed on. */
  | "elements"
  /** The elements between two positions, which are the operands after this one. */
  | "range"
  /** The elements of every element. */
  | "lists"
  | "everything";

/** Operands that the operation does not read as a whole, by position. */
const READS: Readonly<Partial<Record<RtOp, Readonly<Record<number, Reads>>>>> = {
  "seq.length": { 0: "length" },
  "seq.slice": { 0: "range" },
  "seq.concat": { 0: "elements", 1: "elements" },
  "seq.flat": { 0: "lists" },
  "seq.filled": { 1: "none" },
  "seq.fillRange": { 3: "none" },
  "seq.fillRect": { 5: "none" },
  "seq.copyRange": { 2: "elements" },
  "seq.copyRect": { 3: "elements" },
  "seq.splice": { 3: "elements" },
  // The types of the two sides are one type of the source.
  "seq.capacity": { 0: "none" },
};

/** An operand that is passed by reference is read as a whole unless the table says less; one that is given away is not read. */
function readsOf(op: RtOp, index: number): Reads {
  return READS[op]?.[index] ?? (rtParamMode(op, index) === "ref" ? "everything" : "none");
}

/** Compares what an operation reads with what JavaScript has. `operands`: each with its position. */
export function checkOperands(identity: Identity, op: RtOp, operands: readonly { readonly index: number; readonly value: Value }[]): void {
  for (const [i, { index, value }] of operands.entries()) {
    if (typeof value !== "object") continue;
    const reads = readsOf(op, index);
    switch (reads) {
      case "none":
        break;
      case "length":
        identity.length(value);
        break;
      case "elements":
        identity.whole(value);
        break;
      case "range":
        identity.range(value, position(operands, i + 1), position(operands, i + 2));
        break;
      case "lists":
        identity.whole(value);
        if (value.kind === "seq") for (const list of value.items) identity.whole(list);
        break;
      case "everything":
        identity.deep(value);
        break;
      default:
        unreachable(reads, "read of an operand");
    }
  }
}

/** The operand that an operation stores at many positions. */
const FILLS: Readonly<Partial<Record<RtOp, number>>> = { "seq.filled": 1, "seq.fillRange": 2, "seq.fillRect": 4 };

/** For an operation that fills an array: the copies it stores, and its operands with the value they are made of. */
export function fillingOf(op: RtOp, values: readonly Value[]): { readonly copies: Filling; readonly operands: readonly Value[] } | null {
  const at = FILLS[op];
  if (at === undefined) return null;
  const copies = new Filling(arg(values, at));
  return { copies, operands: values.with(at, copies.value) };
}

function position(operands: readonly { readonly value: Value }[], i: number): number {
  return expectIndex(arg(operands.map(({ value }) => value), i));
}
