import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Choices } from "./coll-keys.ts";
import { firstInRange, hardest } from "./json-hard.ts";
import { halfway, numberText } from "./json-numbers.ts";
import { bitsOf } from "./json-row.ts";
import { depthOf } from "./json-texts.ts";
import { JSON_FIXTURE, jsonFixture, KINDS, lines } from "./json.ts";

const hard = hardest();
const generated = jsonFixture(hard).trimEnd().split("\n");

test("the committed lines are what this engine computes", () => {
  const committed = readFileSync(JSON_FIXTURE, "utf8").trimEnd().split("\n");
  expect(committed.length).toBe(generated.length);
  // Line numbers rather than texts: a line has up to a thousand characters.
  expect(generated.flatMap((line, i) => line === committed[i] ? [] : [i + 1])).toEqual([]);
});

test("the lines are a function of the seed", () => {
  for (const kind of KINDS) {
    expect(lines(kind, 7, 3, hard)).toEqual(lines(kind, 7, 3, hard));
    expect(lines(kind, 7, 3, hard)).not.toEqual(lines(kind, 8, 3, hard));
  }
});

test("the committed lines reach every outcome and every escape", () => {
  const fields = generated.map((line) => line.split("\t"));
  const parsed = fields.filter(([kind]) => kind === "parse");
  const share = (outcome: (text: string) => boolean): number => parsed.filter((line) => outcome(line[3] ?? "")).length / parsed.length;
  expect(share((text) => text === "syntax")).toBeGreaterThan(0.15);
  expect(share((text) => text === "depth")).toBeGreaterThan(0.05);
  expect(share((text) => text !== "syntax" && text !== "depth")).toBeGreaterThan(0.3);
  const texts = parsed.filter((line) => line[3] !== "syntax").map((line) => line[2] ?? "").join("");
  for (const escape of ["\\\"", "\\\\", "\\/", "\\b", "\\f", "\\n", "\\r", "\\t", "\\u0000", "\\ud83d\\ude00", "\\ud83d\"", "%feff;", "%1f600;"]) {
    expect({ escape, found: texts.includes(escape) }).toEqual({ escape, found: true });
  }
  const indents = new Set(fields.filter(([kind]) => kind === "stringify").map((line) => line[1]?.[0]));
  expect([...indents].sort()).toEqual(["n", "t"]);
});

test("the search finds the first multiple in a range", () => {
  for (let m = 1n; m <= 23n; m++) {
    for (let a = 0n; a < m; a++) {
      for (let low = 0n; low < m; low++) {
        for (let high = low; high < m; high += 3n) {
          let wanted: bigint | undefined;
          for (let t = m; t-- > 0n;) if ((a * t) % m >= low && (a * t) % m <= high) wanted = t;
          expect(firstInRange(a, m, low, high)).toBe(wanted);
        }
      }
    }
  }
});

test("a halfway point is between two doubles and rounds to the even one", () => {
  const random = new Choices(1);
  for (let i = 0; i < 2000; i++) {
    const text = numberText(random, hard), value = Math.abs(Number(text));
    if (!Number.isFinite(value)) continue;
    const middle = Number(halfway(value)), odd = BigInt(`0x${bitsOf(value)}`) % 2n === 1n;
    expect(middle === value).toBe(!odd);
  }
});

test("the depth of a text ignores brackets in strings", () => {
  expect([depthOf("1"), depthOf("[[],{\"a\":[]}]"), depthOf("\"[[\\\"[\""), depthOf("{\"[\\\\\":[]}")]).toEqual([0, 3, 0, 2]);
});
