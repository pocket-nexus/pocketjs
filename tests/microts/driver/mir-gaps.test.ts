// A program read from the text form of MIR can use the whole language. What a stage has no code
// for is an error of the program that names the stage, and not a defect of the compiler.

import { describe, expect, test } from "bun:test";
import { compileMir } from "../../../microts/compiler/driver/compile.ts";
import type { MirProgram } from "../../../microts/compiler/mir/nodes.ts";
import { printProgram } from "../../../microts/compiler/mir/print.ts";
import type { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { SAMPLES } from "../mir/samples.ts";
import { ACCEPTED } from "../mir/verify-accepts.ts";
import { DEFINITIONS_ACCEPTED } from "../mir/verify-cases-definitions.ts";
import { Kit } from "../mir/verify-kit.ts";
import { WRITES_ACCEPTED } from "../mir/verify-cases-writes.ts";

interface Outcome {
  readonly kind: string;
  /** Code and message of each error. */
  readonly errors: readonly string[];
}

function outcomeOf(text: string): Outcome {
  const { session, result } = compileMir({ text, path: "/work/program.mir" });
  return { kind: result.outcome.kind, errors: session.diagnostics.all().filter(({ severity }) => severity === "error").map(({ code, message }) => `${code} ${message}`) };
}

const missing = (what: string, stage: string): string => `MT7090 ${what} is not implemented in this version: the stage ${stage} has no code for it`;

const HEADER = `mir phase=built dialect=solid\n`;
const ENTRY = `entry init=@init\nfn @init() -> unit role=entry {}\n`;

const TASK = `${HEADER}cap %main unit main
unit main {
  kind module
  storage singleton
  cap %main
  tasks later
  setup @main.setup
  dispose @main.dispose
}
task later unit main fn @later result unit
entry init=@init
fn @init() -> unit role=entry {
  eval call @main.setup()
}
fn @main.setup() -> unitref<main> role=unit-setup {
  return singleton<main>
}
fn @main.dispose(_0:self: unitref<main>) -> unit role=unit-dispose {}
fn @later(_0:self: unitref<main>) -> unit role=task-start async {}
`;

describe("a construct without code", () => {
  test("is reported with the stage that lacks it", () => {
    expect(outcomeOf(TASK)).toEqual({ kind: "errors", errors: [missing(`the task "later"`, "lower-tasks"), missing(`the async function "later"`, "lower-tasks")] });
    expect(outcomeOf(`${HEADER}struct Row { name: str }\nstatic ROW: Row = const ["a"]\n${ENTRY}`)).toEqual({ kind: "errors", errors: [missing(`the static "ROW" with a text inside`, "emit")] });
  });

  test("of a static is a part that allocates", () => {
    expect(outcomeOf(`${HEADER}struct Row { name: str, at: i32 }\nstatic ROW: Row = const ["", 1]\n${ENTRY}`)).toEqual({ kind: "complete", errors: [] });
    expect(outcomeOf(`${HEADER}static TEXT: str = const "a"\n${ENTRY}`)).toEqual({ kind: "complete", errors: [] });
  });
});

const programs: readonly { readonly name: string; readonly build: () => { readonly program: MirProgram; readonly types: TypeInterner } }[] = [
  ...SAMPLES,
  ...[...ACCEPTED, ...DEFINITIONS_ACCEPTED, ...WRITES_ACCEPTED].map(({ rule, name, build }) => ({
    name: `${rule}: ${name}`,
    build: () => {
      const k = new Kit();
      return { program: build(k), types: k.b.interner };
    },
  })),
];

/** A program of the phase "owned" is checked against further rules when it is read. */
const EXPECTED = ["MT7090", "MT0005"];

describe("no valid program is an internal error", () => {
  for (const { name, build } of programs) {
    test(name, () => {
      const { program, types } = build();
      const { kind, errors } = outcomeOf(printProgram(program, types));
      expect(errors.filter((error) => !EXPECTED.some((code) => error.startsWith(code)))).toEqual([]);
      expect(kind).toBe(errors.length === 0 ? "complete" : "errors");
    });
  }
});
