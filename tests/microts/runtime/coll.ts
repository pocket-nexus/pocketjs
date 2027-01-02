// The differential fixture of the collections of the runtime crate:
//   bun tests/microts/runtime/coll.ts
// and seeded sequences beyond it, which are not committed:
//   bun tests/microts/runtime/coll.ts <first seed> <count> <file>
//   MICROTS_COLL_FUZZ=<file> cargo test -p microts-next --test collections_guest
// The Rust test replays every line of the fixture, and of the file when the variable is set,
// and compares each observation with the one this JavaScript engine made.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { sequences } from "./coll-sequence.ts";
import { FIXTURE_DIR } from "./generate.ts";

export const COLLECTIONS_FIXTURE = join(FIXTURE_DIR, "coll.tsv");

/** The seeds of the committed fixture. */
export const COMMITTED = { first: 1, count: 500 } as const;

export function collectionsFixture(): string {
  return sequences(COMMITTED.first, COMMITTED.count);
}

if (import.meta.main) {
  const [first, count, file] = process.argv.slice(2);
  if (first === undefined) writeFileSync(COLLECTIONS_FIXTURE, collectionsFixture());
  else if (count !== undefined && file !== undefined) writeFileSync(file, sequences(Number(first), Number(count)));
  else throw new Error("usage: bun tests/microts/runtime/coll.ts [<first seed> <count> <file>]");
}
