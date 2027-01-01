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

  test("the core suite is well formed", () => {
    const core = discoverSuite(CORE_SUITE);
    expect(core.name).toBe("core");
    expect(core.problems).toEqual([]);
    expect(core.cases.map(({ name }) => name)).toEqual(expect.arrayContaining(["aggregates", "arithmetic", "logging", "strings"]));
  });
});
