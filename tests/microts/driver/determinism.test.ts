// One source with one configuration and one set of forced forms gives one output, byte for byte:
// in one process and in two, from any working directory and in any order of the settings.
import { beforeAll, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import type { AppSettings } from "../../../microts/compiler/driver/app-config.ts";
import { DUMPS } from "../../../microts/compiler/driver/compile.ts";
import { compileAll, FORCED, PROGRAMS } from "./determinism-run.ts";

const SETTINGS: AppSettings = { target: { doubleFpu: false, stackBytes: 8192 }, constants: { A: 1, B: { x: 1, y: [true] } } };
const REORDERED: AppSettings = { constants: { B: { x: 1, y: [true] }, A: 1 }, target: { stackBytes: 8192, doubleFpu: false } };

const script = fileURLToPath(new URL("./determinism-run.ts", import.meta.url));

/** The output of a process of its own. */
function inProcess(cwd: string): string {
  const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, script, JSON.stringify(SETTINGS)], { cwd, stdout: "pipe", stderr: "pipe" });
  if (exitCode !== 0) throw new Error(stderr.toString());
  return stdout.toString();
}

let first: ReadonlyMap<string, string>;
beforeAll(() => {
  first = compileAll(SETTINGS);
}, 60_000);

test("every program has every dump, with the choices of the compiler and with forced forms", () => {
  expect(first.size).toBe(PROGRAMS.length * 2 * DUMPS.length);
  expect(first.get(`${PROGRAMS[0]} --force ${FORCED} config`)).toEndWith(`force ${FORCED}\n`);
  for (const program of PROGRAMS) expect(first.get(`${program} rust`)).toContain("fn ");
});

test("twice in one process", () => {
  expect([...compileAll(REORDERED)]).toEqual([...first]);
}, 60_000);

for (const cwd of ["/", fileURLToPath(new URL(".", import.meta.url))]) {
  test(`in another process that runs in ${cwd === "/" ? cwd : "this directory"}`, () => {
    expect(inProcess(cwd) === JSON.stringify([...first])).toBe(true);
  }, 60_000);
}
