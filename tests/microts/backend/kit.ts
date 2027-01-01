// What the text tests of the Rust emitter share. A test program is written in the text
// form of MIR; its comments carry the FileCheck directives for the Rust output.

import { expect } from "bun:test";
import { emitModule, type EmitOptions } from "../../../microts/compiler/backend/rust/emit.ts";
import { formatParseError, parseMir } from "../../../microts/compiler/mir/parse.ts";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import { fileCheck, formatFailures } from "../../../microts/compiler/testing/filecheck.ts";
import { programOf } from "./observe.ts";

/** A program of functions alone: the header, the entry and an empty initialiser are added. */
export function functions(text: string): string {
  return `mir phase=owned dialect=solid\nentry init=@init\nfn @init() -> unit role=entry {}\n${text}`;
}

/** A module unit with the cells `count`, `items` and `title`. `decls` are further declarations. */
export function withState(fns: string, decls = ""): string {
  return `mir phase=owned dialect=solid
${decls}
cap %main unit main
cap %host host
unit main {
  kind module
  storage singleton
  cap %main
  cells count, items, title
  setup @main.setup
  dispose @main.dispose
}
cell count: i32 unit main kind plain
cell items: [str] unit main kind plain
cell title: str? unit main kind plain
entry init=@init
fn @init() -> unit role=entry caps=[%main exclusive] {
  eval call @main.setup()
}
fn @main.setup() -> unitref<main> role=unit-setup caps=[%main exclusive] {
  cap(%main).unit(singleton<main>).cell(count) = 0i32
  cap(%main).unit(singleton<main>).cell(items) = array<str>[]
  cap(%main).unit(singleton<main>).cell(title) = none:str?
  return singleton<main>
}
fn @main.dispose(_0:self: unitref<main>) -> unit role=unit-dispose {}
${fns}`;
}

/** The Rust text of a program the verifier accepts. */
export function emitted(text: string, options: EmitOptions = {}): string {
  const { program, types } = programOf(text);
  return emitModule(program, types, options).text;
}

/** Checks the output of a program against the directives in its comments. */
export function expectRust(text: string, options: EmitOptions = {}): void {
  const output = emitted(text, options);
  const failures = formatFailures(fileCheck(text, output));
  expect(failures === "" ? "" : `${failures}\n\n${output}`).toBe("");
}

/** The message of the CompilerBug the emitter stops with. The verifier is not asked: some of these programs break its rules. */
export function bugOf(text: string): string {
  const parsed = parseMir(text);
  if ("errors" in parsed) throw new Error(parsed.errors.map(formatParseError).join("\n"));
  try {
    emitModule(parsed.program, parsed.types);
  } catch (error) {
    if (error instanceof CompilerBug) return error.message;
    throw error;
  }
  throw new Error("the emitter reports no bug");
}
