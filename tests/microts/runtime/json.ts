// The differential fixture of the JSON module of the runtime crate:
//   bun tests/microts/runtime/json.ts
// and seeded lines beyond it, which are not committed:
//   bun tests/microts/runtime/json.ts <texts|numbers|doubles|values> <first seed> <count> <file>
//   MICROTS_JSON_FUZZ=<file> cargo test -p microts-next --test json_guest
// The Rust test runs every line of the fixture, and of the file when the variable is set, and
// compares each result with the one this JavaScript engine computed. json-row.ts describes the lines.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { unreachable } from "../../../microts/compiler/support/assert.ts";
import { Choices } from "./coll-keys.ts";
import { FIXTURE_DIR } from "./generate.ts";
import { hardest } from "./json-hard.ts";
import { anyDouble, numberText } from "./json-numbers.ts";
import { bitsOf, encodeText, encodeValue, guestValue, nodeOf } from "./json-row.ts";
import type { Node } from "./json-row.ts";
import { depthOf, parseText } from "./json-texts.ts";
import type { Hard } from "./json-texts.ts";
import { indent, stringifyValue } from "./json-values.ts";

export const JSON_FIXTURE = join(FIXTURE_DIR, "json.tsv");

export const KINDS = ["texts", "numbers", "doubles", "values"] as const;
export type Kind = (typeof KINDS)[number];

/** The seeds of the committed fixture. */
export const COMMITTED: Readonly<Record<Kind, readonly [first: number, count: number]>> = {
  texts: [1, 900], numbers: [1, 500], doubles: [1, 300], values: [1, 300],
};

/** An object of the guest has two names that are one text natively: lone halves are U+FFFD there. */
function merges(node: Node): boolean {
  switch (node.kind) {
    case "array": return node.items.some(merges);
    case "object": return new Set(node.members.map(([name]) => name.toWellFormed())).size < node.members.length || node.members.some(([, value]) => merges(value));
    default: return false;
  }
}

function parseLines(json: string): string[] {
  const line = (limit: number, outcome: string): string => ["parse", limit, encodeText(json), outcome].join("\t");
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return [line(64, "syntax")];
  }
  const node = nodeOf(value), depth = depthOf(json);
  // The guest keeps both members and a native program the later one.
  const outcome = merges(node) ? "merged" : encodeValue(node);
  return depth === 0 ? [line(0, outcome)] : [line(depth, outcome), line(depth - 1, "depth")];
}

function numberLine(json: string): string {
  const value: unknown = JSON.parse(json);
  if (typeof value !== "number") throw new Error(`not a number: ${json}`);
  return ["number", json, bitsOf(value)].join("\t");
}

const doubleLine = (value: number): string => ["double", bitsOf(value), JSON.stringify(value)].join("\t");

function stringifyLine(node: Node, space: number | string): string {
  const argument = typeof space === "number" ? `n${space}` : `t${encodeText(space)}`;
  return ["stringify", argument, encodeValue(node), encodeText(JSON.stringify(guestValue(node), null, space))].join("\t");
}

/** The lines of one seed. `hard` is the list of `hardest`. */
export function linesOf(kind: Kind, seed: number, hard: Hard): string[] {
  const random = new Choices(seed);
  switch (kind) {
    case "texts": return parseLines(parseText(random, hard));
    case "numbers": return [numberLine(numberText(random, hard))];
    case "doubles": return [doubleLine(anyDouble(random))];
    case "values": return [stringifyLine(stringifyValue(random), indent(random))];
    default: return unreachable(kind);
  }
}

export function lines(kind: Kind, first: number, count: number, hard: Hard): string[] {
  return Array.from({ length: count }, (_, i) => linesOf(kind, first + i, hard)).flat();
}

export function jsonFixture(hard: Hard): string {
  const all = KINDS.flatMap((kind) => lines(kind, ...COMMITTED[kind], hard));
  return `${[...all, ...hard.map(numberLine)].join("\n")}\n`;
}

if (import.meta.main) {
  const [name, first, count, file] = process.argv.slice(2);
  const kind = KINDS.find((known) => known === name), hard = hardest();
  if (name === undefined) writeFileSync(JSON_FIXTURE, jsonFixture(hard));
  else if (kind !== undefined && count !== undefined && file !== undefined) writeFileSync(file, `${lines(kind, Number(first), Number(count), hard).join("\n")}\n`);
  else throw new Error(`usage: bun tests/microts/runtime/json.ts [<${KINDS.join("|")}> <first seed> <count> <file>]`);
}
