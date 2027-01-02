// The settings of an application: their defaults, their checks and where they arrive.
import { describe, expect, test } from "bun:test";
import type { AppConfig, AppConfigInput, AppSettings } from "../../../microts/compiler/driver/app-config.ts";
import { compile, compileMir } from "../../../microts/compiler/driver/compile.ts";
import { Pipeline, runPipeline, type Stage } from "../../../microts/compiler/driver/pipeline.ts";
import { configText } from "../../../microts/compiler/driver/reports.ts";
import type { Session } from "../../../microts/compiler/driver/session.ts";
import { nodeSourceHost } from "../../../microts/compiler/driver/source-host-node.ts";
import { memorySourceHost } from "../../../microts/compiler/driver/source-host.ts";
import { VIRTUAL } from "../syntax/fixtures.ts";
import { memorySession, reported } from "./fixtures.ts";

const PROGRAM = { rootDir: "/app", entry: "/app/App.tsx", framework: "solid" } as const;

const sessionOf = (settings: AppSettings): Session => memorySession({ app: { ...PROGRAM, ...settings } });

/** The errors about a configuration that no type checker has seen. */
function errorsOf(settings: unknown): readonly string[] {
  const input: AppConfigInput = Object.assign({ ...PROGRAM }, settings);
  return reported(memorySession({ app: input }));
}

const SETTINGS = {
  tickHz: 30,
  theme: { accent: "red" },
  target: { name: "board", doubleFpu: false, stackBytes: 16_384, jsonDepth: 20, stackArrayBytes: 32, regexpRetries: 5_000, regexpStackBytes: 512 },
  constants: { RELEASE: true, NAME: "a\n", RATIO: 1.5, NONE: null, FEATURES: { touch: false, pads: [1, 2] } },
  regexpForm: "table",
  lints: { "numbers.double": "error" },
} as const satisfies AppSettings;

test("the defaults", () => {
  const { target, constants, regexpForm, lints, theme } = sessionOf({}).app;
  expect(target).toEqual({ name: "host", doubleFpu: true, stackBytes: null, jsonDepth: 64, stackArrayBytes: 64, regexpRetries: 1_000_000, regexpStackBytes: 4096 });
  expect([constants.size, regexpForm, lints, theme]).toEqual([0, "auto", { "numbers.double": "allow" }, undefined]);
});

test("a member that is undefined is absent", () => {
  const input: AppConfigInput = JSON.parse("{}");
  const absent = { tickHz: undefined, target: { jsonDepth: undefined }, constants: undefined, regexpForm: undefined, lints: undefined };
  const session = memorySession({ app: Object.assign(input, PROGRAM, absent) });
  expect(reported(session)).toEqual([]);
  expect(session.app).toEqual(sessionOf({}).app);
});

test("what a configuration does not state is absent and not null", () => {
  // @ts-expect-error: the result has null for a stack that is not stated, and the input has no null
  const session = sessionOf({ target: { stackBytes: null } });
  expect(reported(session)).toEqual(["MT0001 target.stackBytes must be an integer from 1 through 4294967295, not null"]);
});

describe("defaults that follow from the target", () => {
  const levelFor = (target: AppSettings["target"] & object) => sessionOf({ target }).app.lints["numbers.double"];
  const depthFor = (stackBytes: number) => sessionOf({ target: { stackBytes } }).app.target.jsonDepth;

  test("operations on doubles are warned about where the processor has none", () => {
    expect([levelFor({ doubleFpu: false }), levelFor({ doubleFpu: true })]).toEqual(["warn", "allow"]);
    expect(sessionOf({ target: { doubleFpu: false }, lints: { "numbers.double": "allow" } }).app.lints["numbers.double"]).toBe("allow");
  });

  test("the nesting of JSON takes at most half of the stack", () => {
    expect([1 << 20, 19_456, 19_455, 8192, 64].map(depthFor)).toEqual([64, 64, 63, 26, 1]);
    expect(sessionOf({ target: { stackBytes: 8192, jsonDepth: 40 } }).app.target.jsonDepth).toBe(40);
  });
});

test("every setting arrives at a stage", () => {
  const seen: AppConfig[] = [];
  const probe: Stage<string, string> = { name: "probe", run: (text, { app }) => (seen.push(app), text) };
  runPipeline(Pipeline.of(probe), "", sessionOf(SETTINGS));
  expect(seen).toHaveLength(1);
  const { constants, ...rest } = seen[0] ?? sessionOf({}).app;
  expect(rest).toEqual({ ...PROGRAM, entryKind: "component", tickHz: 30, theme: SETTINGS.theme, target: SETTINGS.target, regexpForm: "table", lints: SETTINGS.lints });
  expect([...constants]).toEqual([
    ["FEATURES", { touch: false, pads: [1, 2] }],
    ["NAME", "a\n"],
    ["NONE", null],
    ["RATIO", 1.5],
    ["RELEASE", true],
  ]);
});

test("the compiler passes the settings to the session of a program, and the report has them", () => {
  const entry = `${VIRTUAL}/main.ts`;
  const host = memorySourceHost({ [entry]: "export const one = 1;\n" }, { base: nodeSourceHost() });
  const { session, result } = compile({ entry, host, app: SETTINGS, options: { emit: ["config"], stopAfter: "program" } });
  expect(reported(session)).toEqual([]);
  const report = `entry main.ts (headless)
framework solid
tickHz 30
theme given
target.name "board"
target.doubleFpu false
target.stackBytes 16384
target.jsonDepth 20
target.stackArrayBytes 32
target.regexpRetries 5000
target.regexpStackBytes 512
regexpForm table
lints.numbers.double error
constants.FEATURES {"touch":false,"pads":[1,2]}
constants.NAME "a\\n"
constants.NONE null
constants.RATIO 1.5
constants.RELEASE true
`;
  expect(result.dumps.get("config")).toBe(report);

  const mir = compileMir({
    text: "mir phase=built dialect=solid\nentry init=@init\nfn @init() -> unit role=entry {}\n",
    app: SETTINGS,
    options: { emit: ["config"], stopAfter: "parse", force: new Set(["regexp.table", "numbers.f64"]) },
  });
  expect(reported(mir.session)).toEqual([]);
  expect(mir.result.dumps.get("config")).toBe(`${report.replace("main.ts (headless)", "program.mir (mir)")}force numbers.f64,regexp.table\n`);
});

describe("one error for each member that is wrong", () => {
  const wrong: readonly (readonly [settings: unknown, ...messages: readonly string[]])[] = [
    [{ tickhz: 60 }, 'the configuration has the unknown member "tickhz"'],
    [{ tickHz: "60" }, 'tickHz must be an integer from 1 through 240, not "60"'],
    [{ framework: "react" }, 'framework must be "solid" or "vue", not "react"'],
    [{ entryKind: "library" }, 'entryKind must be "component" or "headless" or "mir", not "library"'],
    [{ entry: 1, rootDir: null }, "rootDir must be a text that is not empty, not null", "entry must be a text that is not empty, not 1"],
    [{ target: "esp32" }, 'target must be an object, not "esp32"'],
    [{ target: null }, "target must be an object, not null"],
    [{ target: { fpu: true } }, 'target has the unknown member "fpu"'],
    [{ target: { name: "" } }, 'target.name must be a text that is not empty, not ""'],
    [{ target: { name: "board" } }, 'target "board" has no doubleFpu: state whether its processor computes doubles'],
    [{ tickHz: 300, target: { name: "host" } }, "tickHz must be an integer from 1 through 240, not 300"],
    [{ target: { doubleFpu: 1 } }, "target.doubleFpu must be true or false, not 1"],
    [{ target: { doubleFpu: null } }, "target.doubleFpu must be true or false, not null"],
    [{ target: { stackBytes: 0 } }, "target.stackBytes must be an integer from 1 through 4294967295, not 0"],
    [{ target: { jsonDepth: 0 } }, "target.jsonDepth must be an integer from 1 through 4294967295, not 0"],
    [{ target: { stackArrayBytes: -1 } }, "target.stackArrayBytes must be an integer from 0 through 4294967295, not -1"],
    [{ target: { regexpRetries: 1.5 } }, "target.regexpRetries must be an integer from 1 through 4294967295, not 1.5"],
    [{ target: { regexpStackBytes: 2 ** 32 } }, "target.regexpStackBytes must be an integer from 1 through 4294967295, not 4294967296"],
    [{ target: { stackBytes: 4096, jsonDepth: 49 } }, "target.jsonDepth is 49, which takes at least 4116 bytes of stack, and target.stackBytes is 4096"],
    [{ target: { stackBytes: 4096, stackArrayBytes: 5000 } }, "target.stackArrayBytes is 5000, which is more than target.stackBytes, 4096"],
    // A wrong value is no value, and a default is not compared with the stack.
    [{ target: { stackBytes: 42, jsonDepth: " " } }, 'target.jsonDepth must be an integer from 1 through 4294967295, not " "'],
    [{ target: { stackBytes: 1, stackArrayBytes: "" } }, 'target.stackArrayBytes must be an integer from 0 through 4294967295, not ""'],
    [{ target: { stackBytes: "4096", jsonDepth: 1_000_000 } }, 'target.stackBytes must be an integer from 1 through 4294967295, not "4096"'],
    [{ regexpForm: "direct" }, 'regexpForm must be "auto" or "table", not "direct"'],
    [{ lints: { "numbers.single": "warn" } }, 'lints has the unknown member "numbers.single"'],
    [{ lints: { "numbers.double": true } }, 'lints.numbers.double must be "allow" or "warn" or "error", not true'],
    [{ lints: [] }, "lints must be an object, not an array"],
    [{ tickHz: 0, regexpForm: 1, target: { jsonDepth: "1", regexpRetries: 0 } },
      'target.jsonDepth must be an integer from 1 through 4294967295, not "1"',
      "target.regexpRetries must be an integer from 1 through 4294967295, not 0",
      "tickHz must be an integer from 1 through 240, not 0",
      'regexpForm must be "auto" or "table", not 1'],
  ];
  for (const [settings, ...messages] of wrong) test(messages[0] ?? "", () => expect(errorsOf(settings)).toEqual(messages.map((message) => `MT0001 ${message}`)));

  test("the largest values", () => {
    const most = 2 ** 32 - 1;
    expect(errorsOf({ tickHz: 240, target: { stackBytes: most, jsonDepth: 1, stackArrayBytes: most, regexpRetries: most, regexpStackBytes: most } })).toEqual([]);
    expect(errorsOf({ target: { stackBytes: 1, jsonDepth: 1 } })).toHaveLength(1);
    expect(errorsOf({ target: { stackBytes: 84, jsonDepth: 1, stackArrayBytes: 0 } })).toEqual([]);
  });

  test("the defaults of a stack that is smaller than each of them", () => {
    expect(errorsOf({ target: { stackBytes: 1 } })).toEqual([]);
  });
});

describe("build constants", () => {
  const cyclic: Record<string, unknown> = { a: 1 };
  cyclic["self"] = [cyclic];
  const shared = { a: 1 };
  const wrong: readonly (readonly [value: unknown, message: string])[] = [
    [undefined, "constants.X is undefined"],
    [Number.NaN, "constants.X is NaN"],
    [Number.POSITIVE_INFINITY, "constants.X is Infinity"],
    [1n, "constants.X is the bigint 1"],
    [() => 1, "constants.X is a function"],
    [new Date(0), "constants.X is an instance of a class"],
    [{ list: [1, undefined] }, "constants.X.list[1] is undefined"],
    [cyclic, "constants.X.self[0] is an object that contains itself"],
  ];
  for (const [value, message] of wrong) test(message, () => expect(errorsOf({ constants: { X: value } })).toEqual([`MT0001 ${message}`]));

  test("an object that is there twice does not contain itself", () => {
    expect(sessionOf({ constants: { X: [shared, shared] } }).app.constants.get("X")).toEqual([{ a: 1 }, { a: 1 }]);
  });

  test("the session has a copy", () => {
    const list = [1];
    const { app } = sessionOf({ constants: { LIST: list } });
    list.push(2);
    expect(app.constants.get("LIST")).toEqual([1]);
  });

  test("names that source can declare", () => {
    const named = (name: string) => errorsOf({ constants: { [name]: 1 } });
    for (const name of ["X", "__DEV__", "$a1", "größe", "of", "type"]) expect(named(name)).toEqual([]);
    for (const name of ["", "1a", "a-b", "a.b", "a b", " a", "a ", "class", "let", "await", "eval", "arguments", "\\u0061", "\\u{62}c", "import.meta.env"]) {
      expect(named(name)).toEqual([`MT0001 constants has the name "${name}", which no \`declare const\` can declare`]);
    }
  });

  test("the levels of a value have a limit", () => {
    const nested = (levels: number, inner: unknown): unknown => Array.from({ length: levels }).reduce<unknown>((value, _, i) => (i % 2 === 0 ? [value] : { a: value }), inner);
    expect(errorsOf({ constants: { X: nested(64, 1), Y: [nested(63, 1), nested(63, 1)] } })).toEqual([]);
    const tooDeep = "MT0001 constants.X nests more than 64 levels of arrays and objects";
    expect(errorsOf({ constants: { X: nested(65, 1) } })).toEqual([tooDeep]);
    // The walk ends at the limit, so the depth of the input decides neither its stack nor its time.
    expect(errorsOf({ constants: { X: nested(1_000_000, 1), Y: nested(65, Number.NaN) } })).toEqual([tooDeep, tooDeep.replace("X", "Y")]);
  });

  test("the report keeps the sign of zero", () => {
    const session = sessionOf({ constants: { A: -0, B: { "a b": [-0, 0, "-0", null, true] }, C: [] } });
    expect(configText(session).split("\n").filter((line) => line.startsWith("constants."))).toEqual(["constants.A -0", 'constants.B {"a b":[-0,0,"-0",null,true]}', "constants.C []"]);
  });

  test("constants that are not an object", () => {
    expect(errorsOf({ constants: ["X"] })).toEqual(["MT0001 constants must be an object, not an array"]);
  });
});
