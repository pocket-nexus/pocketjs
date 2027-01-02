// Module constants that name a place, and the time the analysis takes for many stored closures.

import { expect, test } from "bun:test";
import { type Analysis, analyse } from "./alias-kit.ts";

/** The text of the place the constant names, without the `!` around it; "value" when it is a value of its own. */
function placeOf(a: Analysis, name: string): string {
  const [def] = [...a.aliases.program.defs].filter((d) => d.kind === "global" && d.name === name);
  if (def === undefined) throw new Error(`no module-level binding with the name ${name}`);
  const place = a.aliases.facts.modulePlace(def.id);
  if (place === null) return "value";
  const { sources } = a.aliases.lowered.session;
  return sources.file(place.span.file).text.slice(place.span.start, place.span.end);
}

const TABLE = `interface P { n: i32 }
const table: { rows: P[] } = { rows: [{ n: 1 }, { n: 2 }] };
`;

test("a constant names an object, an element or a field another constant holds", () => {
  const a = analyse(`${TABLE}const whole = table;
const first = table.rows[0]!;
export function main(): i32 { first.n = 4; whole.rows[1]!.n = 5; return table.rows[0]!.n; }`);
  expect(a.errors).toEqual([]);
  expect([placeOf(a, "whole"), placeOf(a, "first"), placeOf(a, "table")]).toEqual(["table", "table.rows[0]", "value"]);
});

test("an append after the initialiser keeps the place", () => {
  const a = analyse(`${TABLE}const first = table.rows[0]!;
export function main(): i32 { table.rows.push({ n: 3 }); first.n = 4; return table.rows[0]!.n; }`);
  expect(a.errors).toEqual([]);
  expect(placeOf(a, "first")).toBe("table.rows[0]");
});

test("a replacement makes the constant a value, and is an error when the object is written", () => {
  const source = (use: string): string => `${TABLE}const first = table.rows[0]!;
export function reset(): void { table.rows = []; }
export function main(): i32 { ${use} return first.n + table.rows[0]!.n; }`;
  const read = analyse(source(""));
  expect([read.errors, placeOf(read, "first")]).toEqual([[], "value"]);
  expect(analyse(source("first.n = 4;")).errors).toEqual([expect.stringMatching(/^MT7030 4: table\.rows = \[\]/)]);
});

test("a write before the initialiser does not count", () => {
  const a = analyse(`${TABLE}table.rows = [{ n: 7 }];
const first = table.rows[0]!;
export function main(): i32 { first.n = 4; return table.rows[0]!.n; }`);
  expect([a.errors, placeOf(a, "first")]).toEqual([[], "table.rows[0]"]);
});

test("an export of the entry module and a position that changes are values", () => {
  const a = analyse(`${TABLE}let at: i32 = 0;
export const shown = table.rows[0]!;
const chosen = table.rows[at]!;
export function main(): i32 { at += 1; return shown.n + chosen.n; }`);
  expect([placeOf(a, "shown"), placeOf(a, "chosen")]).toEqual(["value", "value"]);
});

// The comparison of each new pair of names with all pairs takes minutes for this program.
test("one thousand closures stored in one array", () => {
  const closures = Array.from({ length: 1000 }, (_, i) => `  const k${i} = state.a + ${i};
  hooks.push((s, d) => { s.a += d + k${i}; if (s.b.length < 4) s.b.push("h"); });`);
  const a = analyse(`interface S { a: i32; b: string[] }
const hooks: ((s: S, d: i32) => void)[] = [];
export function main(): i32 { const state: S = { a: 0, b: [] };
${closures.join("\n")}
  for (const h of hooks) h(state, 1);
  return state.a; }`);
  expect(a.errors).toEqual([]);
}, 30_000);
