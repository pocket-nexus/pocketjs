// What the tests of the MIR passes share. A test program is written in the text form of
// MIR; its comments carry the FileCheck directives for the program after the pass.

import { expect } from "bun:test";
import type { CapUse, MirPhase, MirProgram } from "../../../microts/compiler/mir/nodes.ts";
import { formatParseError, parseMir } from "../../../microts/compiler/mir/parse.ts";
import { printProgram } from "../../../microts/compiler/mir/print.ts";
import { verifyMir, type VerifyOptions } from "../../../microts/compiler/mir/verify.ts";
import type { PassContext } from "../../../microts/compiler/passes/pass-context.ts";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import { fileCheck, formatFailures } from "../../../microts/compiler/testing/filecheck.ts";
import type { TypeInterner } from "../../../microts/compiler/types/interner.ts";

export type Pass = (program: MirProgram, context: PassContext) => void;

export interface Parsed {
  readonly program: MirProgram;
  readonly types: TypeInterner;
}

/** A program of functions alone: the header, the entry and an empty initialiser are added. */
export function functions(text: string, phase: MirPhase = "built"): string {
  return `mir phase=${phase} dialect=solid\nentry init=@init\nfn @init() -> unit role=entry {}\n${text}`;
}

/** Two module units with plain cells. `decls` are further declarations, `fns` the functions besides setup, dispose and init. */
export function moduleState(decls: string, fns: string, phase: MirPhase = "view-lowered"): string {
  return `mir phase=${phase} dialect=solid
${decls}
cap %main unit main
cap %other unit other
unit main {
  kind module
  storage singleton
  cap %main
  cells count, items
  setup @main.setup
  dispose @main.dispose
}
unit other {
  kind module
  storage singleton
  cap %other
  cells total
  setup @other.setup
  dispose @other.dispose
}
cell count: i32 unit main kind plain
cell items: [i32] unit main kind plain
cell total: i32 unit other kind plain
entry init=@init
fn @init() -> unit role=entry {
  eval call @main.setup()
  eval call @other.setup()
}
fn @main.setup() -> unitref<main> role=unit-setup {
  return singleton<main>
}
fn @main.dispose(_0: unitref<main>) -> unit role=unit-dispose {}
fn @other.setup() -> unitref<other> role=unit-setup {
  return singleton<other>
}
fn @other.dispose(_0: unitref<other>) -> unit role=unit-dispose {}
${fns}`;
}

export function parse(text: string): Parsed {
  const result = parseMir(text);
  if ("errors" in result) throw new Error(result.errors.map(formatParseError).join("\n"));
  return result;
}

export function expectValid({ program, types }: Parsed, options: VerifyOptions = {}): void {
  expect(verifyMir(program, types, options).map(({ rule, message, stmt }) => `${rule}: ${message}${stmt === null ? "" : ` at ${stmt}`}`)).toEqual([]);
}

/** Runs the passes on a valid program, verifies the result and checks it against the directives in the text. */
export function check(text: string, ...passes: readonly Pass[]): Parsed {
  const parsed = parse(text);
  // The programs leave out the capability lists: the effect analysis fills them.
  expectValid(parsed, { capabilities: false });
  for (const pass of passes) pass(parsed.program, { types: parsed.types });
  expectValid(parsed);
  const result = fileCheck(text, printProgram(parsed.program, parsed.types));
  if (!result.ok) throw new Error(formatFailures(result));
  return parsed;
}

/** The message of the CompilerBug a pass throws. */
export function rejection(text: string, pass: Pass): string {
  const { program, types } = parse(text);
  const { phase } = program;
  try {
    pass(program, { types });
  } catch (e) {
    if (!(e instanceof CompilerBug)) throw e;
    expect(program.phase).toBe(phase);
    return e.message;
  }
  throw new Error("the pass accepts the program");
}

/** The capabilities of each function by name, as `name mode`. */
export function capsByFn({ fns, caps }: MirProgram): Readonly<Record<string, readonly string[]>> {
  const text = ({ cap, mode }: CapUse) => `${caps.get(cap).name} ${mode}`;
  return Object.fromEntries([...fns].map((fn) => [fn.name, fn.caps.map(text)]));
}
