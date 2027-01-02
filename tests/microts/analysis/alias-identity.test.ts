// The alias analysis against JavaScript, read by read. Random programs that the analysis
// accepts are compiled to MIR and run in the interpreter, which compares each read with what
// JavaScript has at that place. A program whose numbers are right and that reads a stale
// object on the way fails here, and not in `alias-random.test.ts`. This file compiles
// fifteen modules, so it takes several seconds.

import { expect, test } from "bun:test";
import { lowerToMir } from "../../../microts/compiler/lower/program.ts";
import { Interpreter, MirTrap } from "../../../microts/compiler/mir/interp.ts";
import { lowerSource } from "../frontend/lower/kit.ts";
import { analyse } from "../lower/kit.ts";
import { analyseLowered } from "./alias-kit.ts";
import { type RandomModule, randomModule } from "./alias-programs.ts";
import { randomSlotModule } from "./alias-slot-programs.ts";
import { randomTreeModule } from "./alias-tree-programs.ts";
import { randomWideModule } from "./alias-wide-programs.ts";

const PROGRAMS = 20;

/** The module without the programs the analysis rejects, whose lines are empty. */
function acceptedOf({ source, cases }: RandomModule): RandomModule {
  const lowered = lowerSource(source);
  const result = analyseLowered(lowered);
  if (result === null) throw new Error("the module is rejected before the alias analysis");
  const errors = result.diagnostics.map(({ primary }) => lowered.session.sources.lineColumn(primary).line);
  const isRejected = ({ from, to }: { readonly from: number; readonly to: number }): boolean => errors.some((line) => line >= from && line <= to);
  const rejected = cases.filter(isRejected);
  const lines = source.split("\n").map((text, i) => (rejected.some(({ from, to }) => i + 1 >= from && i + 1 <= to) ? "" : text));
  return { source: lines.join("\n"), cases: cases.filter((one) => !isRejected(one)) };
}

/** Runs the accepted programs and gives the number of those that end. */
function runAccepted(module: RandomModule, name: string): number {
  const { source, cases } = acceptedOf(module);
  const input = analyse(source);
  const mir = lowerToMir({ ...input, notes: true });
  const script = new Bun.Transpiler({ loader: "ts" }).transformSync(source.replaceAll("export function", "function"));
  const run: unknown = new Function("name", `${script}\nreturn { ${cases.map((one) => one.name).join(", ")} }[name]();`);
  let ended = 0;
  for (const one of cases) {
    const interp = new Interpreter(mir, input.types, { log: () => {}, random: () => 0.5, now: () => 0 }, { checkIdentity: true });
    const text = `${name}, ${one.name}:\n${source.split("\n").slice(one.from - 1, one.to).join("\n")}`;
    try {
      interp.init();
      const actual = interp.text(interp.callExport(one.name));
      expect(`${actual} ${text}`).toBe(`${interpText(typeof run === "function" ? run(one.name) : null)} ${text}`);
      ended++;
    } catch (error) {
      // An access that JavaScript does not allow ends the program in both.
      if (!(error instanceof MirTrap)) throw new Error(`${error instanceof Error ? error.message : String(error)}\n${text}`);
    }
  }
  return ended;
}

const interpText = (value: unknown): string => (Array.isArray(value) ? `[${value.map(interpText).join(",")}]` : String(value));

function expectNoStaleRead(count: number, make: (seed: number, count: number) => RandomModule, least: number): void {
  let ended = 0;
  for (let seed = 1; seed <= count; seed++) ended += runAccepted(make(seed, PROGRAMS), `module ${seed}`);
  expect(ended).toBeGreaterThan(least);
}

test("an accepted program reads what JavaScript has at each place", () => expectNoStaleRead(4, randomModule, 20), 60_000);

test("so does a program over records that contain records of their own type", () => expectNoStaleRead(3, randomTreeModule, 8), 60_000);

test("so does a program whose positions are integers in fields", () => expectNoStaleRead(4, randomSlotModule, 12), 60_000);

test("so does a program whose objects have more names than the analysis tells apart", () => expectNoStaleRead(4, (seed) => randomWideModule(seed, 2), 1), 60_000);
