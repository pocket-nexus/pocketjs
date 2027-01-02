// The table of runtime operations against the runtime crate. The shaping of a body takes
// what a call does from the operation it was written for, so the two have to agree.

import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Expr } from "../../../microts/compiler/backend/rust/ast.ts";
import { method, path } from "../../../microts/compiler/backend/rust/build.ts";
import { MAX_TUPLE } from "../../../microts/compiler/backend/rust/runtime-abi.ts";
import { type BodyFacts, Evaluation } from "../../../microts/compiler/backend/rust/shape-effects.ts";
import { rtOpInfo } from "../../../microts/compiler/mir/rtops.ts";
import { OPERATIONS, operationsProgram } from "./operations.ts";
import { emitted } from "./kit.ts";

const CRATE = fileURLToPath(new URL("../../../engine/microts-next/src/", import.meta.url));

interface CrateFn {
  /** Each parameter: whether it is an exclusive reference. */
  readonly params: readonly boolean[];
  /** The function stops the program for some operands, itself or in a function of its module that it calls. */
  readonly stops: boolean;
}

/** The public functions of a module of the crate, by their name. */
function functionsOf(module: string): ReadonlyMap<string, CrateFn> {
  const files = readdirSync(CRATE, { recursive: true, encoding: "utf8" }).filter((file) => file === `${module}.rs` || (file.startsWith(`${module}/`) && !file.endsWith("_tests.rs")));
  const text = files.map((file) => readFileSync(`${CRATE}${file}`, "utf8")).join("\n").replaceAll(/\/\/.*$/gm, "");
  const found = new Map<string, { readonly params: readonly boolean[]; readonly body: string; readonly isPublic: boolean }>();
  for (const { 1: visible = "", 2: name = "", 3: rest = "" } of text.matchAll(/^( *(?:pub )?)(?:const )?fn (\w+)([^{;]*\{[\s\S]*?\n\1?\}|[^\n]*\})/gm)) {
    const params = rest.slice(0, rest.indexOf("{")).replace(/^<(?:[^<>]|<[^<>]*(?:<[^<>]*>)?[^<>]*>)*>/, "");
    found.set(name, { params: [...params.matchAll(/\w+: (&mut )?|\b_: ()/g)].map(({ 1: mutable }) => mutable !== undefined), body: rest.slice(rest.indexOf("{")), isPublic: visible.includes("pub") });
  }
  const stopping = new Set([...found].filter(([, { body }]) => /panic!|\bstop\(|\bthrow\(|capacity_exceeded\(/.test(body)).map(([name]) => name));
  for (let size = -1; size !== stopping.size; ) {
    size = stopping.size;
    for (const [name, { body }] of found) if ([...stopping].some((other) => new RegExp(`(?<![.\\w])${other}\\(`).test(body))) stopping.add(name);
  }
  return new Map([...found].filter(([, { isPublic }]) => isPublic).map(([name, { params }]) => [name, { params, stops: stopping.has(name) }]));
}

const modules = new Map(["num", "math", "text", "seq", "val"].map((module) => [module, functionsOf(module)]));

test("an operation writes and stops in the crate as the table says", () => {
  const bodies = emitted(operationsProgram()).split("\nfn case_").slice(1);
  const wrong: string[] = [];
  let checked = 0;
  for (const { op } of OPERATIONS) {
    const { pure, params } = rtOpInfo(op);
    for (const body of bodies.filter((each) => each.startsWith(`${op.replace(".", "_").replaceAll(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)}_`))) {
      for (const { 1: module = "", 2: name = "" } of body.matchAll(/microts::(num|math|text|seq|val)::(\w+)\(/g)) {
        const target = modules.get(module)?.get(name);
        // `default` and the functions of `math` are written by a macro of the crate.
        if (target === undefined) continue;
        checked++;
        if (pure && target.params.includes(true)) wrong.push(`${op} is pure, and ${module}::${name} takes an exclusive reference`);
        if (pure && target.stops && !params.includes("mut")) wrong.push(`${op} is pure, and ${module}::${name} can stop the program`);
      }
    }
  }
  // What the patterns above read of the crate.
  expect(modules.get("text")?.get("repeat")).toEqual({ params: [false, false], stops: true });
  expect(modules.get("text")?.get("from_int_radix")).toEqual({ params: [false, false], stops: true });
  expect(modules.get("seq")?.get("splice")).toEqual({ params: [true, false, false, false], stops: false });
  expect(modules.get("seq")?.get("join")).toEqual({ params: [false, false], stops: false });
  expect(wrong).toEqual([]);
  expect(checked).toBeGreaterThan(OPERATIONS.length / 2);
});

test("the crate has the traits of the longest tuple, and of no longer one", () => {
  for (const file of ["text/display.rs", "canon.rs"]) {
    const [, rows = ""] = readFileSync(`${CRATE}${file}`, "utf8").split("\ntuples! {");
    const lengths = rows.slice(0, rows.indexOf("\n}")).split("\n").map((line) => (line.match(/\b[A-Z]\b/g) ?? []).length);
    expect([file, Math.max(...lengths)]).toEqual([file, MAX_TUPLE]);
  }
});

test("a method without an entry in the table can write its receiver and stop the program", () => {
  const facts: BodyFacts = { moves: new WeakSet(), ordered: new WeakSet(), plain: new WeakSet(), onVec: new WeakSet(), variables: new Set(["a"]), temporaries: new Set(), mutable: new Set(), stored: new Set(), shared: new Set(), exclusive: new Set(), origins: new Map() };
  const effects = (expr: Expr) => {
    const evaluation = new Evaluation(facts);
    evaluation.tail(expr);
    return evaluation.effects();
  };
  expect(effects(method(path("a"), "drain_all"))).toMatchObject({ calls: true, stores: true });
  expect(effects(method(path("a"), "len"))).toMatchObject({ calls: false, stores: false });
  expect(effects(method(path("a"), "push", path("b")))).toMatchObject({ calls: false, stores: true });
});
