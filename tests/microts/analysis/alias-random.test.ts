// The alias analysis against JavaScript. Random programs (`alias-programs.ts`) are analysed;
// those it accepts run twice, as JavaScript and with every name an independent value or a
// place as the facts say (`alias-machine.ts`), and give the same numbers. This file lowers
// eight modules of twenty programs each, five with records that contain records of their
// own type (`alias-tree-programs.ts`), eight with positions in fields (`alias-slot-programs.ts`)
// and twelve programs with hundreds of names (`alias-wide-programs.ts`), so it takes several seconds.

import { expect, test } from "bun:test";
import { lowerSource } from "../frontend/lower/kit.ts";
import { analyseLowered } from "./alias-kit.ts";
import { Machine } from "./alias-machine.ts";
import { Stopped } from "./alias-machine-values.ts";
import { type RandomModule, randomModule } from "./alias-programs.ts";
import { randomSlotModule } from "./alias-slot-programs.ts";
import { randomTreeModule } from "./alias-tree-programs.ts";
import { randomWideModule } from "./alias-wide-programs.ts";

const PROGRAMS = 20;

interface Outcome {
  /** Programs that are accepted and give the numbers of JavaScript. */
  readonly equal: number;
  readonly rejected: number;
  /** The accepted programs that give other numbers. */
  readonly different: readonly string[];
}

function compare(seed: number, make: (seed: number, count: number) => RandomModule): Outcome {
  const { source, cases } = make(seed, PROGRAMS);
  const lowered = lowerSource(source);
  const result = analyseLowered(lowered);
  if (result === null) throw new Error(`module ${seed} is rejected before the alias analysis`);
  const script = new Bun.Transpiler({ loader: "ts" }).transformSync(source.replaceAll("export function", "function"));
  const run: unknown = new Function("name", `${script}\nreturn { ${cases.map(({ name }) => name).join(", ")} }[name]();`);
  const machine = new Machine(result.program, result.closures, result.facts);
  const errors = result.diagnostics.map(({ primary }) => lowered.session.sources.lineColumn(primary).line);
  let equal = 0;
  let rejected = 0;
  const different: string[] = [];
  for (const { name, from, to } of cases) {
    if (errors.some((line) => line >= from && line <= to)) {
      rejected++;
      continue;
    }
    const expected = outcome(() => (typeof run === "function" ? run(name) : null));
    const actual = outcome(() => machine.run(name));
    // A program that stops in JavaScript has no numbers to compare.
    if (expected === "stopped" || actual === "stopped") continue;
    if (expected === actual) equal++;
    else different.push(`module ${seed}, ${name}: ${actual} instead of ${expected}\n${source.split("\n").slice(from - 1, to).join("\n")}`);
  }
  return { equal, rejected, different };
}

/** The numbers, the word "stopped" for an access JavaScript does not allow, or the message of a fault of the facts. */
function outcome(run: () => unknown): string {
  try {
    return String(run());
  } catch (error) {
    if (error instanceof Stopped || error instanceof TypeError) return "stopped";
    return error instanceof Error ? error.message : String(error);
  }
}

function expectEqual(count: number, make: (seed: number, count: number) => RandomModule, least: number): void {
  const outcomes = Array.from({ length: count }, (_, seed) => compare(seed + 1, make));
  expect(outcomes.flatMap(({ different }) => different).join("\n\n")).toBe("");
  // Neither answer is given to nearly all programs, so both are tested.
  const total = (number: (outcome: Outcome) => number): number => outcomes.reduce((sum, one) => sum + number(one), 0);
  expect(total(({ equal }) => equal)).toBeGreaterThan(least);
  expect(total(({ rejected }) => rejected)).toBeGreaterThan(least);
}

test("an accepted program gives the results of JavaScript", () => expectEqual(8, randomModule, 40), 60_000);

test("so does a program over records that contain records of their own type", () => expectEqual(5, randomTreeModule, 15), 60_000);

test("so does a program whose positions are integers in fields", () => expectEqual(8, randomSlotModule, 25), 60_000);

test("so does a program whose objects have more names than the analysis tells apart", () => expectEqual(6, (seed) => randomWideModule(seed, 2), 1), 60_000);
