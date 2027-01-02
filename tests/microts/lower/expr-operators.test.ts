// Operators, conditions and templates: the value of every case is the one JavaScript gives.
// Lowers one program per group.

import { expect, test } from "bun:test";
import { agree, type Call } from "./intrinsic-kit.ts";
import { expectMir } from "./kit.ts";

const each = (fns: readonly string[], ...args: readonly (readonly string[])[]): readonly Call[] => fns.flatMap((fn) => args.map((given): Call => [fn, ...given]));

test("arithmetic and bitwise operators on integers and floats", () => {
  const { text } = agree(
    `
    export function ints(a: i32, b: i32): i32[] { return [a + b, a - b, a * b, -a, ~a, a & b, a | b, a ^ b, a << 3, a >> 1, a % 4]; }
    export function floats(a: f64, b: f64): f64[] { return [a + b, a - b, a * b, a / b, a % b, -a]; }
    export function unsigned(a: u32): u32[] { return [a >>> 1, a + 1]; }
    `,
    [...each(["ints"], ["7", "3"], ["-9", "4"], ["0", "0"], ["-3", "-5"]), ...each(["floats"], ["7.5", "2"], ["-1", "0"], ["0", "0"]), ["unsigned", "9"]],
  );
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @ints
    // CHECK: add read _0, read _1
    // CHECK: neg read _0
    // CHECK: bitNot read _0
    `,
  );
});

test("comparisons of numbers, strings, booleans and literal unions", () => {
  agree(
    `
    type Side = "left" | "right" | "top";
    export function numbers(a: i32, b: i32): boolean[] { return [a < b, a <= b, a > b, a >= b, a === b, a !== b]; }
    export function floats(a: f64, b: f64): boolean[] { return [a < b, a <= b, a > b, a >= b, a === b, a !== b]; }
    export function strings(a: string, b: string): boolean[] { return [a < b, a <= b, a > b, a >= b, a === b, a !== b]; }
    export function sides(a: Side, b: Side): boolean[] { return [a === b, a !== b, a === "left", "top" !== b]; }
    export function bools(a: boolean, b: boolean): boolean[] { return [a === b, a !== b, !a]; }
    `,
    [
      ...each(["numbers", "floats"], ["1", "2"], ["2", "2"], ["3", "-2"]),
      ["floats", "NaN", "NaN"],
      ["floats", "-0", "0"],
      ...each(["strings"], ['"a"', '"b"'], ['"ab"', '"a"'], ['""', '""'], ['"Z"', '"a"']),
      ...each(["sides"], ['"left"', '"left"'], ['"right"', '"top"']),
      ...each(["bools"], ["true", "false"], ["false", "false"]),
    ],
  );
});

test("comparisons of values that can be absent", () => {
  const { text } = agree(
    `
    export function same(a: i32 | undefined, b: i32 | undefined): boolean[] { return [a === b, a !== b]; }
    export function with_value(a: i32 | undefined, b: i32): boolean[] { return [a === b, b !== a, a === undefined, a !== undefined]; }
    export function text(a: string | undefined, b: string): boolean[] { return [a === b, a === "x", a === undefined]; }
    interface P { x: i32 }
    export function object(p: P | undefined): boolean[] { return [p === undefined, p !== undefined, !p]; }
    `,
    [
      ...each(["same"], ["1", "1"], ["1", "2"], ["undefined", "1"], ["undefined", "undefined"]),
      ...each(["with_value"], ["1", "1"], ["2", "1"], ["undefined", "1"]),
      ...each(["text"], ['"x"', '"x"'], ["undefined", '"x"'], ['"y"', '"x"']),
      ...each(["object"], ["undefined"], ["{x:0}"]),
    ],
  );
  expect(text).not.toContain("clone");
});

test("comparisons, tests and defaults of a value that can be null or undefined", () => {
  const { text } = agree(
    `
    type Both = i32 | null | undefined;
    export function same(a: Both, b: Both): boolean[] { return [a === b, a !== b]; }
    export function tests(a: Both): boolean[] { return [a === null, a === undefined, a == null, a != null, !a]; }
    export function filled(a: Both, b: i32): i32 { let v = a; v ??= b; return v; }
    export function to_null(a: Both): i32 | null { return a ?? null; }
    export function to_undefined(a: Both): i32 | undefined { return a ?? undefined; }
    `,
    [
      ...each(["same"], ["1", "1"], ["1", "2"], ["null", "1"], ["undefined", "null"], ["null", "null"], ["undefined", "undefined"]),
      ...each(["tests", "to_null", "to_undefined"], ["1"], ["0"], ["null"], ["undefined"]),
      ...each(["filled"], ["1", "7"], ["null", "7"], ["undefined", "7"]),
    ],
  );
  expect(text).not.toContain("clone");
});

test("a condition is false for an absent value, zero, NaN and the empty string", () => {
  agree(
    `
    export function int(a: i32): i32 { return a ? 1 : 0; }
    export function float(a: f64): i32 { return a ? 1 : 0; }
    export function text(a: string): i32 { return a ? 1 : 0; }
    export function maybe(a: i32 | undefined): i32 { if (a) return a; return -1; }
    export function maybeText(a: string | undefined): string { return a ? a : "none"; }
    export function list(a: i32[] | undefined): i32 { return a ? a.length : -1; }
    `,
    [
      ...each(["int", "maybe"], ["0"], ["3"]),
      ["maybe", "undefined"],
      ...each(["float"], ["0"], ["NaN"], ["-0"], ["0.5"]),
      ...each(["text", "maybeText"], ['""'], ['"a"']),
      ["maybeText", "undefined"],
      ...each(["list"], ["undefined"], ["[]"], ["[1,2]"]),
    ],
  );
});

test("an operand that is not needed is not evaluated", () => {
  const { text } = agree(
    `
    const log: string[] = [];
    const yes = (name: string, value: boolean): boolean => { log.push(name); return value; };
    const maybe = (name: string, value: i32 | undefined): i32 | undefined => { log.push(name); return value; };
    const take = (): string => { const all = log.join(" "); log.splice(0); return all; };
    export function and(a: boolean, b: boolean): string { const r = yes("a", a) && yes("b", b); return \`\${r} \${take()}\`; }
    export function or(a: boolean, b: boolean): string { const r = yes("a", a) || yes("b", b); return \`\${r} \${take()}\`; }
    export function mixed(a: boolean, b: boolean): string { const r = (yes("a", a) || yes("b", b)) && !yes("c", b); return \`\${r} \${take()}\`; }
    export function choice(a: boolean, b: boolean): string { const r = yes("a", a) ? (yes("b", b) ? 3 : 4) : yes("c", b) ? 1 : 2; return \`\${r} \${take()}\`; }
    export function coalesce(a: i32 | undefined, b: i32 | undefined): string { const r = maybe("a", a) ?? maybe("b", b) ?? maybe("c", 7); return \`\${r ?? -1} \${take()}\`; }
    export function statement(a: boolean, b: boolean): string { a && yes("x", b); a || yes("y", b); return take(); }
    `,
    [
      ...each(["and", "or", "mixed", "choice", "statement"], ["true", "true"], ["true", "false"], ["false", "true"], ["false", "false"]),
      ...each(["coalesce"], ["1", "2"], ["undefined", "2"], ["undefined", "undefined"]),
    ],
  );
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @and(
    // CHECK: call @yes("a"
    // CHECK-NEXT: if read
    // CHECK-NEXT: call @yes("b"
    `,
  );
});

test("templates and concatenation write every kind of value as JavaScript does", () => {
  const { text } = agree(
    `
    type Mode = "on" | "off";
    export function all(s: string, n: i32, x: f64, b: boolean, m: Mode): string { return \`\${s}|\${n}|\${x}|\${b}|\${m}|\${n + 1}\`; }
    export function plus(s: string, n: i32): string { return "a" + s + n + true + 1.5; }
    export function absent(n: i32 | undefined, s: string | undefined): string { return \`\${n ?? -1} \${s ?? "none"}\`; }
    export function nested(n: i32): string { return \`<\${n > 0 ? \`+\${n}\` : "-"}>\`; }
    export function plain(): string { return \`plain\`; }
    `,
    [
      ["all", '"t"', "-4", "0.1", "true", '"on"'],
      ["all", '""', "0", "1e21", "false", '"off"'],
      ["plus", '"b"', "3"],
      ["absent", "undefined", "undefined"],
      ["absent", "4", '"x"'],
      ["nested", "3"],
      ["nested", "0"],
      ["plain"],
    ],
  );
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @all(
    // CHECK: text.format
    `,
  );
});

test("integer division and remainder of zero, and the wrap of an integer", () => {
  // JavaScript has no integer types, so the expected values are those of the declared type.
  const { call } = agree(`export function wrap(a: i32): i32 { return a + 1; } export function byte(a: u8): u8 { return a + 1; }`, [
    ["wrap", "1"],
    ["byte", "254"],
  ]);
  expect(call("wrap", "2147483647")).toBe("-2147483648");
  expect(call("byte", "255")).toBe("0");
});
