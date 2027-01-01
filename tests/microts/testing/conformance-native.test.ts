import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { discoverSuite } from "../../../microts/compiler/testing/cases.ts";
import { formatReport, runSuite } from "../../../microts/compiler/testing/conformance.ts";
import type { SuiteReport } from "../../../microts/compiler/testing/conformance.ts";
import { guestRunner } from "../../../microts/compiler/testing/guest.ts";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import { canon } from "../../../microts/compiler/testing/canon.ts";
import { cargoPath, nativeRunner } from "../../../microts/compiler/testing/native.ts";
import type { NativeCaseUnit } from "../../../microts/compiler/testing/native.ts";
import { writeProject } from "../../../microts/compiler/testing/native-project.ts";
import type { CaseOutcome } from "../../../microts/compiler/testing/runner.ts";
import { formatObservation } from "../../../microts/compiler/testing/observation.ts";
import { temporarySuite } from "./conformance-fixtures.ts";

// The Rust modules stand in for the output of the compiler.

const PURE_TS = `
  import type { i32 } from "@pocketjs/framework/solid/std";
  interface Point { y: i32; x: i32; label?: string }
  function add(a: i32, b: i32): i32 { return a + b; }
  export function case_add(): i32 { return add(2, 3); }
  export function case_point(): Point[] { return [{ x: 1, y: 2 }, { y: 4, x: 3, label: "p\\u0001\\"" }]; }
  export function case_floats(): number[] { return [1.0, 1 / 3, -0, 1e21, 0 / 0]; }
  export function case_nothing(): void {}
  // @native-only: wraps
  export function case_wrap(): i32 { return 0; }
`;

const PURE: NativeCaseUnit = {
  name: "pure-values",
  rustModule: `
use microts::canon::{Canon, ObjectWriter};

struct Point { x: i32, y: i32, label: Option<String> }

impl Canon for Point {
    fn canon(&self, out: &mut String) {
        ObjectWriter::new().field("y", &self.y).field("x", &self.x).optional("label", &self.label).finish(out);
    }
}

fn add(a: i32, b: i32) -> i32 { a.wrapping_add(b) }

fn points() -> Vec<Point> {
    vec![Point { x: 1, y: 2, label: None }, Point { x: 3, y: 4, label: Some(String::from("p\\u{1}\\"")) }]
}`,
  entries: [
    { fn: "case_add", call: "add(2, 3)" },
    { fn: "case_point", call: "points()" },
    { fn: "case_floats", call: "[1.0_f64, 1.0 / 3.0, -0.0, 1e21, f64::NAN]" },
    { fn: "case_nothing", call: "()" },
    { fn: "case_wrap", call: "add(i32::MAX, 1)" },
  ],
};

const STATE_TS = `
  import type { i32 } from "@pocketjs/framework/solid/std";
  export let count: i32 = 1;
  export let names: string[] = [];
  export const probes = ["count", "names"];
  console.log("ready", count);
  export function case_push(): i32 { names.push("a b"); console.log("pushed", names.length); return names.length; }
  export function case_trap(): string { count = 7; console.log("line\\n"); throw new Error("js message"); }
  export function case_after(): string { return names[0]!; }
`;

const STATE: NativeCaseUnit = {
  name: "state",
  rustModule: `
struct State { count: i32, names: Vec<String> }

fn init(host: &mut crate::harness::Host) -> State {
    host.log("ready 1");
    State { count: 1, names: Vec::new() }
}

fn push(state: &mut State, host: &mut crate::harness::Host) -> i32 {
    state.names.push(String::from("a b"));
    host.log(&format!("pushed {}", state.names.len()));
    state.names.len() as i32
}

fn trap(state: &mut State, host: &mut crate::harness::Host) -> String {
    state.count = 7;
    host.log("line\\n");
    panic!("index {} out of range", 3)
}`,
  setup: "init(host)",
  entries: [
    { fn: "case_push", call: "push(state, host)" },
    { fn: "case_trap", call: "trap(state, host)" },
    { fn: "case_after", call: "state.names[0]" },
  ],
  probes: [
    { name: "count", read: "state.count" },
    { name: "names", read: "state.names" },
  ],
};

/** Each of these ends in its own way; none may affect another case. */
const FAULTS: Readonly<Record<string, NativeCaseUnit>> = {
  flood: {
    name: "flood",
    rustModule: 'fn f(host: &mut crate::harness::Host) -> i32 { let text = "x".repeat(1000); loop { host.log(&text); } }',
    entries: [{ fn: "case_a", call: "f(host)" }],
  },
  // rustc reports the error inside the macro of the standard library.
  "macro-error": {
    name: "macro-error",
    rustModule: "struct S; fn f() -> i32 { assert_eq!(S, S); 1 }",
    entries: [{ fn: "case_a", call: "f()" }],
  },
  "init-trap": { name: "init-trap", rustModule: "", setup: 'panic!("no state")', entries: [{ fn: "case_a", call: "1" }] },
  overflow: {
    name: "overflow",
    rustModule: "fn add(a: i32, b: i32) -> i32 { a + b }",
    entries: [{ fn: "case_a", call: "add(std::hint::black_box(i32::MAX), 1)" }],
  },
  abort: {
    name: "abort",
    rustModule: "fn stop() -> i32 { std::process::abort() }",
    entries: [{ fn: "case_a", call: "1" }, { fn: "case_b", call: "stop()" }],
  },
  endless: {
    name: "endless",
    rustModule: "fn spin() -> i32 { loop { std::hint::spin_loop() } }",
    entries: [{ fn: "case_a", call: "spin()" }],
  },
  "type-error": { name: "type-error", rustModule: 'fn f() -> i32 { "text" }', entries: [{ fn: "case_a", call: "f()" }] },
  "borrow-error": {
    name: "borrow-error",
    rustModule: "fn f() -> usize { let v = vec![1]; drop(v); v.len() }",
    entries: [{ fn: "case_a", call: "f()" }],
  },
};
const ENTRY_A = "export function case_a() {}";

const TIMEOUT = 600_000;
const cargo = cargoPath();
if (cargo === undefined) console.warn("native conformance scaffolding: skipped, cargo is not installed");

describe.skipIf(cargo === undefined)("native runner", () => {
  const good = temporarySuite({ "pure-values/main.ts": PURE_TS, "state/main.ts": STATE_TS });
  const faults = temporarySuite({
    ...Object.fromEntries(Object.keys(FAULTS).map((name) => [`${name}/main.ts`, ENTRY_A])),
    "abort/main.ts": `${ENTRY_A}\nexport function case_b() {}`,
    "compile-error/main.ts": ENTRY_A,
    "compiler-bug/main.ts": ENTRY_A,
    "view/App.tsx": "export default () => null;",
  });
  afterAll(() => {
    good.remove();
    faults.remove();
  });

  test("hand-written modules agree with the guest", async () => {
    const units = new Map([PURE, STATE].map((unit) => [unit.name, unit]));
    const native = nativeRunner({
      suite: "scaffolding",
      compile: ({ name }) => {
        const unit = units.get(name);
        return unit === undefined ? { kind: "failed", message: "no unit" } : { kind: "unit", unit };
      },
    });
    const report: SuiteReport = await runSuite(good.directory, [guestRunner(), native]);
    expect(formatReport(report)).toEndWith("on guest, native: 2 passed, 0 failed, 0 skipped\n");
    const lines = (name: string): readonly string[] => {
      const outcome = report.cases.find((testCase) => testCase.name === name)?.outcomes.get("native");
      return outcome?.kind === "observed" ? outcome.observations.map(formatObservation) : [];
    };
    expect(lines("pure-values")).toEqual([
      "result case_add 5",
      'result case_point [{x:1,y:2},{label:"p\\u0001\\"",x:3,y:4}]',
      "result case_floats [1,0.3333333333333333,0,1e+21,NaN]",
      "result case_nothing undefined",
      "result case_wrap -2147483648",
    ]);
    expect(lines("state")).toEqual([
      'log init "ready 1"',
      'log case_push "pushed 1"',
      "result case_push 1",
      "probe case_push count 1",
      'probe case_push names ["a b"]',
      'log case_trap "line\\n"',
      'trap case_trap "index 3 out of range"',
      'result case_after "a b"',
      "probe case_after count 7",
      'probe case_after names ["a b"]',
    ]);
  }, TIMEOUT);

  describe("faults", () => {
    let outcomes: ReadonlyMap<string, CaseOutcome> = new Map();
    beforeAll(async () => {
      const runner = nativeRunner({
        suite: "scaffolding-faults",
        timeoutMs: 2000,
        compile: ({ name }) => {
          if (name === "compiler-bug") throw new CompilerBug("type without a layout");
          const unit = FAULTS[name];
          return unit === undefined ? { kind: "failed", message: "error MT2040: not supported" } : { kind: "unit", unit };
        },
      });
      outcomes = await runner.run(discoverSuite(faults.directory).cases);
    }, TIMEOUT);

    test("a panic while the modules initialise", () => {
      expect(outcomes.get("init-trap")).toEqual({ kind: "observed", observations: [{ kind: "trap", fn: "init", message: "no state" }] });
    });

    test("an overflow of an operation that does not wrap", () => {
      expect(outcomes.get("overflow")).toMatchObject({ kind: "observed", observations: [{ kind: "trap", fn: "case_a" }] });
    });

    test("an abort and an endless loop", () => {
      expect(outcomes.get("abort")).toMatchObject({
        kind: "failed",
        message: expect.stringContaining("in case_b"),
        observations: [{ kind: "result", fn: "case_a", text: "1" }],
      });
      expect(outcomes.get("endless")).toMatchObject({ kind: "failed", message: "no end after 2000 ms, in case_a" });
    });

    test("the output of a case is bounded", () => {
      expect(outcomes.get("flood")).toMatchObject({ kind: "failed", message: "more than 16777216 bytes of observations, in case_a" });
    });

    test("errors of rustc belong to the case whose module has them", () => {
      expect(outcomes.get("type-error")).toMatchObject({ kind: "failed", message: expect.stringContaining("error[E0308]") });
      expect(outcomes.get("borrow-error")).toMatchObject({ kind: "failed", message: expect.stringContaining("error[E0382]") });
      expect(outcomes.get("macro-error")).toMatchObject({ kind: "failed", message: expect.stringContaining("error[E0369]") });
    });

    test("compiler errors and component cases", () => {
      expect(outcomes.get("compile-error")).toMatchObject({ kind: "failed", message: "error MT2040: not supported" });
      expect(outcomes.get("compiler-bug")).toMatchObject({ kind: "failed", message: expect.stringContaining("type without a layout") });
      expect(outcomes.get("view")?.kind).toBe("skipped");
    });
  });
});

describe.skipIf(cargo === undefined)("native runner, repeated", () => {
  const suite = temporarySuite({ "x/main.ts": ENTRY_A, "y/main.ts": ENTRY_A });
  const outputRoot = join(suite.directory, "../repeated-output");
  afterAll(() => suite.remove());
  const { cases } = discoverSuite(suite.directory);

  /** The results of a run in which the case function returns the given Rust expression. */
  const results = async (name: string, call: string, selected = cases): Promise<readonly string[]> => {
    const runner = nativeRunner({
      suite: name,
      outputRoot,
      compile: (testCase) => ({ kind: "unit", unit: { name: testCase.name, rustModule: "", entries: [{ fn: "case_a", call }] } }),
    });
    return [...await runner.run(selected)].map(([key, outcome]) =>
      `${key} ${outcome.kind === "skipped" ? outcome.reason : outcome.observations.map(formatObservation).join()}`);
  };

  test("a changed case is built again", async () => {
    for (const n of ["1", "2", "3"]) expect(await results("changed", n)).toEqual([`x result case_a ${n}`, `y result case_a ${n}`]);
  }, TIMEOUT);

  test("concurrent runs that share a directory do not mix", async () => {
    const [first, second, third] = await Promise.all([
      results("shared name", "1"),
      results("shared-name", "2", cases.slice(0, 1)),
      results("other", "3"),
    ]);
    expect(first).toEqual(["x result case_a 1", "y result case_a 1"]);
    expect(second).toEqual(["x result case_a 2"]);
    expect(third).toEqual(["x result case_a 3", "y result case_a 3"]);
  }, TIMEOUT);

  test("the canonical text of both languages is the same", async () => {
    // Every power of two with its neighbours, as bit patterns.
    const bits = Array.from({ length: 2047 }, (_, exponent) => BigInt(exponent) << 52n).flatMap((b) => [b, b + 1n, b === 0n ? b : b - 1n]);
    const view = new DataView(new ArrayBuffer(8));
    const numbers = bits.map((b) => (view.setBigUint64(0, b), view.getFloat64(0)));
    const literals = bits.map((b) => `f64::from_bits(${b})`).join(", ");
    const text = `${String.fromCharCode(...Array.from({ length: 0x900 }, (_, i) => i))}\u2028\u2029\ufeff\uffff\u{1f600}`;
    const escaped = Array.from(text, (char) => `\\u{${(char.codePointAt(0) ?? 0).toString(16)}}`).join("");
    const keys = ["b", "a", "A", "10", "9", "", "a-b", "\uff21", "\u{1f600}", "a:1,b", "$_1"];
    const object = keys.map((key, i) => `object.field("${key}", &${i});`).join(" ");
    const call = `{
      struct O;
      impl microts::canon::Canon for O {
        fn canon(&self, out: &mut String) { let mut object = microts::canon::ObjectWriter::new(); ${object} object.finish(out); }
      }
      (vec![${literals}], "${escaped}", O, None::<i32>, (), 0.1f32, Some(&O), Box::new(1))
    }`;
    const record = Object.fromEntries(keys.map((key, i) => [key, i]));
    const expected = canon([numbers, text, record, undefined, undefined, Math.fround(0.1), record, 1]);
    const [line] = await results("canon", call, cases.slice(0, 1));
    expect(line === `x result case_a ${expected}`).toBe(true);
  }, TIMEOUT);
});

describe("writeProject", () => {
  const output = temporarySuite();
  afterAll(() => output.remove());
  const options = { packageName: "p", directory: join(output.directory, "p"), runtimeCrate: '/a "b"/microts-next' };
  const unit = (name: string): NativeCaseUnit => ({ name, rustModule: "", entries: [] });

  test("stale modules are removed and unchanged files are not rewritten", () => {
    writeProject([unit("one"), unit("fn")], options);
    const source = join(options.directory, "src");
    expect(readdirSync(source).sort()).toEqual(["case_fn.rs", "case_one.rs", "harness.rs", "main.rs"]);
    const before = statSync(join(source, "case_one.rs")).mtimeMs;
    writeProject([unit("one")], options);
    expect(readdirSync(source).sort()).toEqual(["case_one.rs", "harness.rs", "main.rs"]);
    expect(statSync(join(source, "case_one.rs")).mtimeMs).toBe(before);
    expect(readFileSync(join(options.directory, "Cargo.toml"), "utf8")).toContain('path = "/a \\"b\\"/microts-next"');
  });

  test("names that map to one module are an error", () => {
    expect(() => writeProject([unit("a-b"), unit("a_b")], options)).toThrow("case_a_b.rs");
  });

  test("the seed lock file is used once", () => {
    const directory = join(output.directory, "locked");
    mkdirSync(directory);
    const seedLock = join(output.directory, "seed.lock");
    writeFileSync(seedLock, "first");
    writeProject([], { ...options, directory, seedLock });
    writeFileSync(seedLock, "second");
    writeProject([], { ...options, directory, seedLock });
    expect(existsSync(join(directory, "Cargo.lock"))).toBe(true);
    expect(readFileSync(join(directory, "Cargo.lock"), "utf8")).toBe("first");
  });
});
