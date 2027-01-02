// Writes the differential fixtures of the runtime crate:
//   bun tests/microts/runtime/generate.ts
// Each row holds an operation, its arguments and the result this JavaScript engine computes.
// `cargo test -p microts-next --features canon` compares the crate with the rows.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { approximateTable, numTable } from "./num-rows.ts";
import { seqTable } from "./seq-rows.ts";
import { canonTable, formatTable, textTable } from "./text-rows.ts";

export const FIXTURE_DIR = join(import.meta.dir, "../../../engine/microts-next/tests/fixtures");

/** The file whose results two engines may compute with different last digits. */
export const APPROXIMATE = "math-approximate.tsv";

export function fixtures(): ReadonlyMap<string, string> {
  return new Map([
    ["num.tsv", numTable().text()],
    [APPROXIMATE, approximateTable().text()],
    ["text.tsv", textTable().text()],
    ["format.tsv", formatTable().text()],
    ["seq.tsv", seqTable().text()],
    ["canon.tsv", canonTable().text()],
  ]);
}

if (import.meta.main) {
  mkdirSync(FIXTURE_DIR, { recursive: true });
  for (const [name, text] of fixtures()) writeFileSync(join(FIXTURE_DIR, name), text);
}
