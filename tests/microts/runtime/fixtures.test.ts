import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RT_OPS } from "../../../microts/compiler/mir/rtops.ts";
import { fuzz } from "./fuzz.ts";
import { APPROXIMATE, FIXTURE_DIR, fixtures } from "./generate.ts";

const generated = fixtures();
const committed = (name: string): string => readFileSync(join(FIXTURE_DIR, name), "utf8");

/** Line numbers rather than texts: the files have thousands of lines. */
function differingLines(actual: string, expected: string, same: (a: string, b: string) => boolean): number[] {
  const a = actual.split("\n"), b = expected.split("\n");
  if (a.length !== b.length) return [Math.min(a.length, b.length)];
  return a.flatMap((line, i) => same(line, b[i] ?? "") ? [] : [i + 1]);
}

/** Equal arguments, and results a few units in the last place apart. */
function sameWithinEngineFreedom(a: string, b: string): boolean {
  if (a === b) return true;
  const cutA = a.lastIndexOf("\t") + 1, cutB = b.lastIndexOf("\t") + 1;
  const single = a[cutA] === "f";
  const x = Number(a.slice(cutA + 1)), y = Number(b.slice(cutB + 1));
  return a.slice(0, cutA + 1) === b.slice(0, cutB + 1) && Math.abs(x - y) <= Math.abs(y) * 2 ** (single ? -21 : -50);
}

test("the committed fixtures are the output of generate.ts", () => {
  for (const [name, text] of generated) {
    const same = name === APPROXIMATE ? sameWithinEngineFreedom : (a: string, b: string): boolean => a === b;
    expect({ name, lines: differingLines(committed(name), text, same).slice(0, 10) }).toEqual({ name, lines: [] });
  }
});

test("the random rows are a function of the seed", () => {
  const first = fuzz(7n, 5), again = fuzz(7n, 5), other = fuzz(8n, 5);
  expect([...first.keys()].sort()).toEqual([...generated.keys()].sort());
  for (const [name, rows] of first) {
    expect(again.get(name) === rows).toBe(true);
    expect(other.get(name) === rows).toBe(false);
  }
});

test("every runtime operation has fixture rows", () => {
  const group = (op: string): string => op.slice(0, op.indexOf("."));
  const ops = Object.keys(RT_OPS);
  const covered = ["num", "math", "text", "seq", "val"];
  // The groups without rows: their operations act on the storage of the generated program or on
  // the host. A new group fails this test until it is added to one of the two lists.
  const skipped = ["cell", "unit", "host"];
  expect([...new Set(ops.map(group))].filter((name) => !covered.includes(name))).toEqual(skipped);

  const rows = new Set([...generated.values()].flatMap((text) => text.trimEnd().split("\n").map((line) => line.split(/[\t:]/, 1)[0] ?? "")));
  // Operations without a JavaScript counterpart. The Rust tests of the crate cover them. The
  // copies within one array have the rows of the copy with the suffix "within".
  const native = ["text.append", "text.toCap", "text.enumName", "seq.withCapacity", "seq.copyRangeWithin", "seq.copyRectWithin", "seq.toCap", "seq.fromCap", "seq.capacity", "val.default"];
  expect(ops.filter((op) => covered.includes(group(op)) && !rows.has(op))).toEqual(native);
});
