import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { chain } from "./txt-chain.ts";
import { ALL_OPS, gridLines } from "./txt-rows.ts";
import { TXT_FIXTURE, txtFixture } from "./txt.ts";

const opOf = (line: string): string => line.split(/[\t>]/, 1)[0] ?? "";

test("the committed lines are what this engine computes", () => {
  const generated = txtFixture().split("\n"), committed = readFileSync(TXT_FIXTURE, "utf8").split("\n");
  expect(committed.length).toBe(generated.length);
  // Line numbers rather than texts: the file has thousands of lines.
  expect(generated.flatMap((line, i) => line === committed[i] ? [] : [i + 1])).toEqual([]);
  expect(statSync(TXT_FIXTURE).size).toBeLessThan(600_000);
});

test("a chain is a function of its seed", () => {
  expect(chain(7)).toEqual(chain(7));
  expect(chain(7)).not.toEqual(chain(8));
});

test("the grid and the chains reach every operation", () => {
  const all = [...ALL_OPS].sort();
  expect([...new Set(gridLines().map(opOf))].sort()).toEqual(all);
  const chained = new Set(Array.from({ length: 400 }, (_, seed) => chain(seed)).flat().map(opOf));
  expect([...chained].filter((op) => op !== "start").sort()).toEqual(all);
});

test("the lines hold lone halves as operands and as results", () => {
  const lines = gridLines().map((line) => line.split("\t"));
  const lone = (field: string | undefined): boolean => /%d83d(?!%de)|(?<!%d83d)%de00/.test(field ?? "");
  expect(lines.filter((line) => lone(line[1])).length).toBeGreaterThan(1000);
  expect(lines.filter((line) => lone(line.at(-1))).length).toBeGreaterThan(300);
});
