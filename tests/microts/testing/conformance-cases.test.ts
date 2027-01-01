import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { CaseFormatError, discoverSuite, loadCase, parseHeadlessEntry } from "../../../microts/compiler/testing/cases.ts";
import { CORE_SUITE, temporarySuite } from "./conformance-fixtures.ts";

const parse = (text: string) => parseHeadlessEntry("main.ts", text);

describe("parseHeadlessEntry", () => {
  test("functions in source order, whatever their form", () => {
    const { functions, probes } = parse(`
      export function case_b() { return 1; }
      function case_private() {}
      export const case_a = () => 2, other = 3, case_c = function () { return 3; };
      export function helper(n: number) { return n; }
      const text = "export function case_text() {}";
      export function case_0(): void {}
    `);
    expect(functions).toEqual([{ name: "case_b" }, { name: "case_a" }, { name: "case_c" }, { name: "case_0" }]);
    expect(probes).toEqual([]);
  });

  test("probes name exported variables, in list order", () => {
    const { probes } = parse(`
      export let count = 0;
      export const [first, { second }] = [1, { second: 2 }];
      let late = 0;
      export { late as renamed };
      export const probes = ["second", "count", "renamed", "first"] as const;
      export function case_a() {}
    `);
    expect(probes).toEqual(["second", "count", "renamed", "first"]);
  });

  test("markers directly above a function", () => {
    const { functions } = parse(`
      // @differs: belongs to nothing, because a blank line follows

      export function case_plain() {}
      // @native-only: wraps at 2^31
      export function case_wrap() {}
      // Single precision.
      // @differs: the guest keeps doubles: 0.1
      // More text.
      export const case_single = () => 1;
      export function case_after() {} // @differs: trailing comment of the line
      export function case_last() {
        // @native-only: inside a body
      }
    `);
    expect(functions).toEqual([
      { name: "case_plain" },
      { name: "case_wrap", marker: { kind: "native-only", reason: "wraps at 2^31" } },
      { name: "case_single", marker: { kind: "differs", reason: "the guest keeps doubles: 0.1" } },
      { name: "case_after" },
      { name: "case_last" },
    ]);
  });

  test("a native-only marker needs no reason", () => {
    expect(parse("// @native-only\nexport function case_a() {}").functions).toEqual([
      { name: "case_a", marker: { kind: "native-only", reason: "" } },
    ]);
  });

  const invalid: readonly (readonly [string, string, string])[] = [
    ["no case function", "export const a = 1;", "main.ts:1:1: the entry exports no function whose name starts with"],
    ["parameters", "export function case_a(n: number) {}", '"case_a" must have no parameters'],
    ["async", "export const case_a = async () => {};", '"case_a" must be a synchronous function'],
    ["generator", "export function* case_a() {}", '"case_a" must be a synchronous function'],
    ["not a function", "export const case_a = 1;", '"case_a" must be a function declaration'],
    ["export list", "function case_a() {}\nexport { case_a };", 'main.ts:2:10: "case_a" must be exported where it is declared'],
    ["overloads", "export function case_a(): void;\nexport function case_a() {}", "main.ts:1:1: \"case_a\" must be one declaration with a body"],
    ["default export", "export default function case_a() {}", '"case_a" must be exported by its name'],
    ["export star", 'export * from "./more.ts";\nexport function case_a() {}', '"export *" is not allowed in the entry'],
    ["probes in an export list", 'export let n = 1; const probes = ["n"]; export { probes };\nexport function case_a() {}', '"probes" must be exported where it is declared'],
    ["native-only without colon", "// @native-only wraps\nexport function case_a() {}", "the marker must give a reason"],
    ["marker without reason", "// @differs\nexport function case_a() {}", "the marker must give a reason"],
    ["two markers", "// @differs: a\n// @native-only: b\nexport function case_a() {}", "takes one marker"],
    ["unknown probe", 'let x = 1; export const probes = ["x"];\nexport function case_a() {}', 'probe "x" is not an exported variable'],
    ["computed probes", 'export const probes = ["x"].slice();\nexport function case_a() {}', "must be an array literal of string literals"],
  ];
  for (const [name, text, message] of invalid) {
    test(`rejects ${name}`, () => {
      expect(() => parse(text)).toThrow(CaseFormatError);
      expect(() => parse(text)).toThrow(message);
    });
  }
});

describe("the framework of a headless case", () => {
  const CASE = "export function case_a() {}";
  /** The framework of a case whose entry has these import lines. */
  function frameworkOf(imports: string, files: Readonly<Record<string, string>> = {}): string | undefined {
    const suite = temporarySuite({ "a/main.ts": `${imports}\n${CASE}`, ...files });
    try {
      const loaded = loadCase(join(suite.directory, "a"));
      return loaded.kind === "headless" ? loaded.framework : loaded.kind;
    } finally {
      suite.remove();
    }
  }

  const rows: readonly (readonly [string, string, string | undefined])[] = [
    ["no import", "", undefined],
    ["Solid", 'import { createSignal } from "solid-js";', "solid"],
    ["the Solid store", 'import { createStore } from "solid-js/store";', "solid"],
    ["Vue", 'import { ref } from "vue";', "vue"],
    ["a namespace import", 'import * as solid from "solid-js";', "solid"],
    ["the hooks of Solid", 'import { onMount } from "@pocketjs/framework/lifecycle";', "solid"],
    ["the hooks of Vue", 'import { onMounted } from "@pocketjs/framework/vue-vapor/lifecycle";', "vue"],
    ["types only", 'import type { Ref } from "vue";\nimport { type Accessor } from "solid-js";', undefined],
    ["a type and a value", 'import { type Ref, ref } from "vue";', "vue"],
    ["the library of numbers", 'import { f32, idiv } from "@pocketjs/framework/vue-vapor/std";', undefined],
    ["tasks", 'import { frames } from "@pocketjs/framework/vue-vapor/std";', "vue"],
    ["renamed tasks", 'import { after as wait } from "@pocketjs/framework/solid/std";', "solid"],
    ["Vue and a shared module of Solid", 'import { frames } from "@pocketjs/framework/solid/std";\nimport { ref } from "vue";', "vue"],
  ];
  for (const [name, imports, framework] of rows) {
    test(name, () => expect(frameworkOf(imports)).toBe(framework));
  }

  test("helper modules, by imports and re-exports, in a cycle", () => {
    const files = { "a/b.ts": 'export * from "./c";', "a/c.ts": 'import "./main.ts";\nexport { ref } from "vue";' };
    expect(frameworkOf('import { ref } from "./b.ts";', files)).toBe("vue");
    expect(frameworkOf('import type { ref } from "./b.ts";', files)).toBeUndefined();
    expect(frameworkOf('import { x } from "./absent.ts";')).toBeUndefined();
  });

  test("a case does not use both", () => {
    expect(() => frameworkOf('import { ref } from "vue";\nimport "./b.ts";', { "a/b.ts": 'import "solid-js";' })).toThrow(CaseFormatError);
  });
});

describe("discoverSuite", () => {
  const suite = temporarySuite({
    "b/main.ts": "export function case_b() {}",
    "a-1/App.tsx": "export default () => null;",
    "a-1/tape.json": "[]",
    "vue/App.vue": "<template />",
    "empty/notes.txt": "",
    "both/main.ts": "export function case_b() {}",
    "both/App.vue": "<template />",
    "broken/main.ts": "export {};",
    "a_1/main.ts": "export function case_b() {}",
    "Upper/main.ts": "export function case_b() {}",
    "README.md": "",
  });
  afterAll(() => suite.remove());

  test("cases are sorted by name and malformed directories are reported", () => {
    const { cases, problems } = discoverSuite(suite.directory);
    expect(cases.map(({ kind, name }) => `${kind} ${name}`)).toEqual(["view a-1", "headless b", "view vue"]);
    expect(problems.map(({ name }) => name)).toEqual(["Upper", "a_1", "both", "broken", "empty"]);
    expect(problems[1]?.message).toBe('case "a_1" and case "a-1" must differ in more than "-" and "_"');
    expect(problems[2]?.message).toContain("found main.ts, App.vue");
    expect(problems[4]?.message).toContain("found none");
  });

  test("the tape is optional", () => {
    expect(loadCase(join(suite.directory, "a-1")).tape).toBe(join(suite.directory, "a-1/tape.json"));
    expect(loadCase(join(suite.directory, "b"))).not.toHaveProperty("tape");
  });

  test("the pending list gives the reason of a case", () => {
    const pending = temporarySuite({
      "a/main.ts": "export function case_a() {}",
      "b/main.ts": "export function case_b() {}",
      "pending.json": '{ "b": "MT2004: no dispatch", "gone": "was renamed", "a": "" }',
    });
    try {
      const { cases, problems } = discoverSuite(pending.directory);
      expect(cases.map(({ name, pending: reason }) => [name, reason])).toEqual([
        ["a", undefined],
        ["b", "MT2004: no dispatch"],
      ]);
      expect(problems).toEqual([
        { name: "a", message: 'pending.json must give a reason for "a"' },
        { name: "gone", message: 'pending.json names "gone", which is not a directory of the suite' },
      ]);

      for (const [text, message] of [["[]", "must be an object that maps case names to reasons"], ["{", "pending.json: "]] as const) {
        pending.write("pending.json", text);
        const broken = discoverSuite(pending.directory);
        expect(broken.problems.map(({ name }) => name)).toEqual(["pending.json"]);
        expect(broken.problems[0]?.message).toContain(message);
      }
    } finally {
      pending.remove();
    }
  });

  test("the core suite is well formed", () => {
    const core = discoverSuite(CORE_SUITE);
    expect(core.name).toBe("core");
    expect(core.problems).toEqual([]);
    expect(core.cases.map(({ name }) => name)).toEqual(expect.arrayContaining(["aggregates", "arithmetic", "logging", "strings"]));
  });
});
