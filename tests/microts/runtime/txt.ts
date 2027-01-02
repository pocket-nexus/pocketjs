// The differential fixture of the texts of two widths:
//   bun tests/microts/runtime/txt.ts
// and seeded chains beyond it, which are not committed:
//   bun tests/microts/runtime/txt.ts <first seed> <count> <file>
//   MICROTS_TXT_FUZZ=<file> cargo test -p microts-next --test txt_guest -- --nocapture
// or the lines of every code point, which compare the Unicode versions of the two sides:
//   bun tests/microts/runtime/txt.ts characters <file>
// The Rust test runs every line of the fixture, and of the file when the variable is set, in
// several stored forms of each text. txt-row.ts describes the lines.

import { closeSync, openSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { FIXTURE_DIR } from "./generate.ts";
import { chain } from "./txt-chain.ts";
import { characterLines, gridLines } from "./txt-rows.ts";

export const TXT_FIXTURE = join(FIXTURE_DIR, "txt.tsv");
/** The chains of the committed fixture. */
export const CHAINS = 90;

export const txtFixture = (): string => `${[...gridLines(), ...seeded(1, CHAINS)].join("\n")}\n`;

/** Writes the lines in blocks: a file can be larger than the longest string. */
function writeLines(file: string, lines: Iterable<string>): void {
  const out = openSync(file, "w");
  let block: string[] = [];
  const flush = (): void => {
    if (block.length > 0) writeSync(out, `${block.join("\n")}\n`);
    block = [];
  };
  for (const line of lines) {
    block.push(line);
    if (block.length === 10_000) flush();
  }
  flush();
  closeSync(out);
}

function* seeded(first: number, count: number): Generator<string> {
  for (let seed = first; seed < first + count; seed++) yield* chain(seed);
}

if (import.meta.main) {
  const [first, second, file] = process.argv.slice(2);
  if (first === undefined) writeFileSync(TXT_FIXTURE, txtFixture());
  else if (first === "characters" && second !== undefined) writeLines(second, characterLines());
  else if (second !== undefined && file !== undefined) writeLines(file, seeded(Number(first), Number(second)));
  else throw new Error("usage: txt.ts [<first seed> <count> <file> | characters <file>]");
}
