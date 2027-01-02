// The generator of random programs: one seed gives one program, and TypeScript accepts it.

import { describe, expect, test } from "bun:test";
import { Batch } from "../../../microts/compiler/testing/fuzz/batch.ts";
import { runGuest } from "../../../microts/compiler/testing/fuzz/guest-script.ts";
import { jobOf } from "../../../microts/compiler/testing/fuzz/job.ts";
import { PROFILES } from "../../../microts/compiler/testing/fuzz/profiles.ts";
import { randomProgram } from "../../../microts/compiler/testing/fuzz/program.ts";
import { printProgram } from "../../../microts/compiler/testing/fuzz/tree.ts";

const sourceOf = (seed: number): string => printProgram(randomProgram(seed), "source");

test("a seed gives one program", () => {
  const first = Array.from({ length: 60 }, (_, seed) => sourceOf(seed));
  // In another order, so that nothing one program leaves behind changes the next.
  const second = Array.from({ length: 60 }, (_, i) => sourceOf(59 - i)).reverse();
  expect(second).toEqual(first);
  expect(new Set(first).size).toBe(60);
});

test("a profile changes the program of a seed", () => {
  expect(new Set(PROFILES.map((profile) => printProgram(randomProgram(7, profile), "source"))).size).toBe(PROFILES.length);
});

test("TypeScript accepts every program", () => {
  const sources = Array.from({ length: 250 }, (_, i) => sourceOf(5000 + i));
  const batch = new Batch(sources);
  expect(sources.flatMap((_, i) => batch.errorsOf(i).map((error) => `seed ${5000 + i}: ${error}`))).toEqual([]);
}, 60_000);

describe("the programs run", () => {
  const outcomes = Array.from({ length: 400 }, (_, i) => runGuest(jobOf(randomProgram(8000 + i))));

  test("most of them to the end of every function", () => {
    const ended = outcomes.filter((outcome) => outcome.kind === "observed" && !outcome.isTrap);
    expect(ended.length).toBeGreaterThan(200);
  });

  test("and every function shows the objects it can name", () => {
    const results = outcomes.flatMap((outcome) => (outcome.kind === "observed" ? outcome.lines.filter((line) => line.startsWith("result ")) : []));
    expect(results.filter((line) => line.endsWith(" []")).length).toBe(0);
  });
});
