// How many instances one function may have, and how many a nesting of calls needs.

import { describe, expect, test } from "bun:test";
import { MAX_INSTANCES } from "../../../microts/compiler/analysis/instance-limit.ts";
import { lowerToMir, tryLowerToMir } from "../../../microts/compiler/lower/program.ts";
import { InstanceLimit } from "../../../microts/compiler/lower/unsupported.ts";
import { Diagnostics } from "../../../microts/compiler/support/diag.ts";
import { analyse, compileCase } from "./kit.ts";

const levels = (count: number, level: (i: number) => string): string => Array.from({ length: count }, (_, i) => level(i + 1)).join("\n");

/** Each level gives the next one two functions: level `h0` has 2 ** count bindings. */
const doubled = (count: number): string => `
  function h0(f: () => i32): i32 { return f(); }
  ${levels(count, (i) => `function h${i}(f: () => i32): i32 { return h${i - 1}(() => f() + 1) + h${i - 1}(() => f() + 2); }`)}
  export function run(): i32 { return h${count}(() => 1); }
`;

/** Each level has one binding, whose two functions capture the same two. */
const shared = (count: number): string => `
  function h0(f: () => i32, g: () => i32): i32 { return f() * 10 + g(); }
  ${levels(count, (i) => `function h${i}(f: () => i32, g: () => i32): i32 { return h${i - 1}(() => f() + g(), () => f() - g()); }`)}
  export function run(): i32 { return h${count}(() => 1, () => 2); }
`;

describe("the limit", () => {
  test("admits a function with the most instances it may have", () => {
    const mir = lowerToMir(analyse(doubled(10)));
    expect([...mir.fns].filter(({ name }) => name.startsWith("h0[")).length).toBe(MAX_INSTANCES);
  });

  test("names the function, the call and the calls that lead there", () => {
    const diagnostics = new Diagnostics();
    expect(tryLowerToMir(analyse(doubled(16)), diagnostics)).toBe(null);
    const [error, ...others] = diagnostics.all();
    expect(others).toEqual([]);
    expect(error?.code).toBe("MT7044");
    expect(error?.message).toBe("`h5` needs more than 1,024 instances");
    expect(error?.notes).toEqual([`this call is reached through ${["run", ...Array.from({ length: 11 }, (_, i) => `h${16 - i}`)].map((name) => `\`${name}\``).join(", ")}`]);
    expect(error?.help).toContain("stored in an object");
    const { start = 0, end = 0 } = error?.primary ?? {};
    expect(end - start).toBe("h5(() => f() + 1)".length);
  });

  test("ends the lowering", () => {
    expect(() => lowerToMir(analyse(doubled(30)))).toThrow(InstanceLimit);
  });
});

describe("one binding per level", () => {
  test("is one instance per level, however often a function below it is captured", () => {
    const { fns, call } = compileCase(shared(6));
    expect(["h0", "h1", "h6"].map((name) => fns(`${name}[`).length)).toEqual([1, 1, 1]);
    // (f, g) becomes (f + g, f - g): two levels double both.
    expect(call("run")).toBe("96");
  });

  test("takes work linear in the depth", () => {
    const program = lowerToMir(analyse(shared(60)));
    expect([...program.fns].filter(({ name }) => name.startsWith("h")).length).toBe(61 + 2 * 60);
  });
});
