// The verifier on damaged programs: it reports an issue and does not throw.

import { expect, test } from "bun:test";
import type { HirProgram } from "../../../microts/compiler/hir/nodes.ts";
import { assertHirValid, verifyHir } from "../../../microts/compiler/hir/verify.ts";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import { Kit } from "./kit.ts";
import { isRecord } from "./reflect.ts";
import { validSamples } from "./samples.ts";

/** A number field of a node or of a table entry, which a test changes and sets back. */
interface Slot {
  readonly holder: object;
  readonly key: string;
  readonly value: number;
  readonly path: string;
}

/** Numbers that are no id and no position: every value of the field is a program. */
const VALUES: ReadonlySet<string> = new Set(["span", "file", "value"]);

function* slots(holder: object, path: string): Generator<Slot> {
  for (const [key, value] of Object.entries(holder)) {
    if (typeof value === "number" && !VALUES.has(key)) yield { holder, key, value, path: `${path}.${key}` };
    else if (key !== "span" && (isRecord(value) || Array.isArray(value))) yield* slots(value, Array.isArray(holder) ? path : `${path}.${key}`);
  }
}

const slotsOf = ({ defs, locals, modules, entry }: HirProgram): Slot[] => [...defs, ...locals, ...modules, entry].flatMap((part) => [...slots(part, "kind" in part ? part.kind : "local")]);

test("an id that is in no table is an issue", () => {
  const undetected = new Set<string>();
  const thrown = new Map<string, string>();
  const met = new Set<string>();
  let count = 0;
  for (const { name, program, types } of validSamples()) {
    for (const { holder, key, value, path } of slotsOf(program)) {
      const first = !met.has(path);
      met.add(path);
      for (const wrong of first ? [99_999, -1, 0.5] : [99_999]) {
        count++;
        Reflect.set(holder, key, wrong);
        try {
          if (verifyHir(program, types).length === 0) undetected.add(path);
          else if (first) expect(() => assertHirValid(program, types)).toThrow("invalid HIR");
        } catch (error) {
          thrown.set(`${name}: ${path} = ${wrong}`, String(error));
        }
        Reflect.set(holder, key, value);
      }
    }
    expect(verifyHir(program, types)).toEqual([]);
  }
  expect([...thrown].slice(0, 5)).toEqual([]);
  expect([...undetected]).toEqual([]);
  expect(count).toBeGreaterThan(3000);
});

test("functions that enclose each other are an issue", () => {
  const k = new Kit("solid");
  const m = k.module("m");
  m.fn("f", {}, (f) => f.do(f.lambda("outer", {}, (g) => g.do(g.lambda("inner", {}, (h) => h.do(h.lambda("last", {}, () => {})))))));
  m.finish();
  const { program, types } = k.sample("cycle", { kind: "headless", module: m.id });
  const named = (name: string) => [...program.defs].find((def) => def.name === name)?.id ?? null;
  const defs = program.defs.map((def) => (def.kind === "fn" && def.name === "outer" ? { ...def, parent: named("inner") } : def));
  expect(verifyHir({ ...program, defs }, types).map((issue) => issue.rule)).toContain("fn-parent");
});

test("a node that is a part of itself is an issue", () => {
  const k = new Kit("solid");
  const m = k.module("m");
  const sum = k.bin("add", k.i32(1), k.i32(2));
  m.finish((f) => f.do(sum));
  const { program, types } = k.sample("loop", { kind: "headless", module: m.id });
  Reflect.set(sum, "left", sum);
  expect(verifyHir(program, types).map((issue) => issue.rule)).toEqual(["expr-id"]);
});

test("the report of a program that cannot be printed has the issue", () => {
  const k = new Kit("solid");
  const m = k.module("m");
  const value = k.i32(1);
  m.finish((f) => f.do(value));
  const { program, types } = k.sample("unprintable", { kind: "headless", module: m.id });
  Reflect.set(value, "ty", 99_999);
  let thrown: unknown;
  try {
    assertHirValid(program, types);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(CompilerBug);
  expect(thrown instanceof CompilerBug ? thrown.detail : "").toContain("(not printable:");
});
