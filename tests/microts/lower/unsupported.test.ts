// A construct without a lowering is reported at the code that has it.

import { expect, test } from "bun:test";
import { tryLowerToMir } from "../../../microts/compiler/lower/program.ts";
import { Diagnostics } from "../../../microts/compiler/support/diag.ts";
import { analyse } from "./kit.ts";

/** The text at each report. */
function rejected(program: string): readonly string[] {
  const source = `import type { i32 } from "@pocketjs/framework/solid/std";\n${program}`;
  const diagnostics = new Diagnostics();
  const input = analyse({ "main.ts": source });
  expect(tryLowerToMir(input, diagnostics)).toBe(null);
  return diagnostics.all().map(({ code, primary }) => {
    expect(code).toBe("MT7090");
    return source.slice(primary.start, primary.end);
  });
}

test("in an exported function", () => {
  expect(rejected(`export async function later(): Promise<i32> { return 1; }`)).toEqual(["export async function later(): Promise<i32> { return 1; }"]);
});

test("in a function a closure class calls", () => {
  const [at, ...others] = rejected(`
    const tasks: (() => Promise<i32>)[] = [async () => 2, async () => 3];
    export function run(i: i32): void { void tasks[i]!(); }
  `);
  expect(others).toEqual([]);
  expect(at).toContain("tasks[i]!()");
});

test("in the type of a variable", () => {
  const [at] = rejected(`
    async function one(): Promise<i32> { return 1; }
    export function run(): void { const held = one(); void held; }
  `);
  expect(at).toContain("one()");
});
