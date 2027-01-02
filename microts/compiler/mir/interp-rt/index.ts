// The implementation of every runtime operation the interpreter knows. Each is tested
// against the fixture rows of the runtime crate (tests/microts/interp/rt-fixtures.test.ts).
// A wave that adds a group of operations adds a file with its implementations to GROUPS.

import { bug } from "../../support/assert.ts";
import { isRtOp, type RtOp } from "../rtops.ts";
import { HOST } from "./host.ts";
import { MATH } from "./math.ts";
import { NUM } from "./num.ts";
import { later, type RtImpl } from "./op.ts";
import { SEQ } from "./seq.ts";
import { TEXT } from "./text.ts";
import { VAL } from "./val.ts";

/** Operations on state that the interpreter does not have yet, with the wave that adds them. */
const LATER = {
  "cell.notify": later("reactive"),
  "cell.track": later("reactive"),
  "unit.erase": later("reactive"),
  "unit.cast": later("reactive"),
} as const;

const GROUPS: readonly Readonly<Partial<Record<RtOp, RtImpl>>>[] = [NUM, MATH, TEXT, SEQ, VAL, HOST, LATER];

const IMPLEMENTATIONS: ReadonlyMap<string, RtImpl> = new Map(GROUPS.flatMap((group) => Object.entries(group)));

export function rtImpl(op: RtOp): RtImpl {
  return IMPLEMENTATIONS.get(op) ?? bug(`the interpreter has no implementation of the operation "${op}"`);
}

/** The operations with an entry; a test compares them with the table of rtops.ts. */
export function knownRtOps(): readonly RtOp[] {
  return [...IMPLEMENTATIONS.keys()].filter(isRtOp);
}
