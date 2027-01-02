// Strings. Positions count UTF-16 code units, so the texts have characters of one and of two.
// Lowers one program per group.

import { expect, test } from "bun:test";
import { agree, type Call, lower } from "./intrinsic-kit.ts";

/** An accented letter, a letter of three bytes, a surrogate pair, and the empty text. */
const TEXTS = ['"abcabc"', '"aé漢😀b"', '"😀"', '""'];
const POSITIONS = ["0", "1", "3", "4", "-1", "-3", "99", "-99"];

function over(fn: string, ...rest: readonly (readonly string[])[]): readonly Call[] {
  const tails = rest.reduce<readonly (readonly string[])[]>((done, values) => done.flatMap((args) => values.map((value) => [...args, value])), [[]]);
  return TEXTS.flatMap((text) => tails.map((tail): Call => [fn, text, ...tail]));
}

test("lengths and single characters", () => {
  agree(
    `
    export function units(t: string): i32 { return t.length; }
    export function points(t: string): i32 { return len(t); }
    export function at(t: string, i: i32): string | undefined { return t.at(i); }
    export function charAt(t: string, i: i32): string { return t.charAt(i); }
    export function pointAt(t: string, i: i32): i32 | undefined { return t.codePointAt(i); }
    `,
    [...over("units"), ...over("points"), ...["at", "charAt", "pointAt"].flatMap((fn) => over(fn, POSITIONS))],
  );
});

test("the code of a character inside the text", () => {
  // JavaScript gives NaN outside, which an i32 cannot hold.
  agree(`export function code(t: string, i: i32): i32 { return t.charCodeAt(i); }`, [["code", '"aé😀"', "0"], ["code", '"aé😀"', "1"], ["code", '"aé😀"', "2"], ["code", '"aé😀"', "3"]]);
});

test("parts of a text, with and without an end", () => {
  agree(
    `
    export function slice(t: string, a: i32, b: i32): string { return t.slice(a, b); }
    export function from(t: string, a: i32): string { return t.slice(a); }
    export function substring(t: string, a: i32, b: i32): string { return t.substring(a, b); }
    export function rest(t: string, a: i32): string { return t.substring(a); }
    `,
    [...["slice", "substring"].flatMap((fn) => over(fn, POSITIONS, POSITIONS)), ...["from", "rest"].flatMap((fn) => over(fn, POSITIONS))],
  );
});

test("searches, with and without a position", () => {
  const needles = ['"b"', '"c"', '""', '"😀"', '"bca"'];
  const names = ["indexOf", "lastIndexOf", "includes", "startsWith", "endsWith"];
  const source = names.map((name) => {
    const ty = name.endsWith("dexOf") ? "i32" : "boolean";
    return `export function ${name}(t: string, n: string): ${ty} { return t.${name}(n); }
      export function ${name}At(t: string, n: string, at: i32): ${ty} { return t.${name}(n, at); }`;
  });
  agree(source.join("\n"), names.flatMap((name) => [...over(name, needles), ...over(`${name}At`, needles, POSITIONS)]));
});

test("changes of a whole text", () => {
  const names = ["toUpperCase", "toLowerCase", "trim", "trimStart", "trimEnd"];
  const texts = ['"  Straße É "', '"\\t x \\n"', '""', '"İ"'];
  agree(
    names.map((name) => `export function ${name}(t: string): string { return t.${name}(); }`).join("\n"),
    names.flatMap((name) => texts.map((text): Call => [name, text])),
  );
});

test("padding, repetition and replacement", () => {
  agree(
    `
    export function start(t: string, n: i32): string { return t.padStart(n); }
    export function startWith(t: string, n: i32, f: string): string { return t.padStart(n, f); }
    export function end(t: string, n: i32): string { return t.padEnd(n); }
    export function endWith(t: string, n: i32, f: string): string { return t.padEnd(n, f); }
    export function repeat(t: string, n: i32): string { return t.repeat(n); }
    export function first(t: string, p: string, r: string): string { return t.replace(p, r); }
    export function all(t: string, p: string, r: string): string { return t.replaceAll(p, r); }
    `,
    [
      ...["start", "end"].flatMap((fn) => over(fn, ["0", "8", "-1"])),
      ...["startWith", "endWith"].flatMap((fn) => over(fn, ["9"], ['"xy"', '""'])),
      ...over("repeat", ["0", "3"]),
      ...["first", "all"].flatMap((fn) => over(fn, ['"b"', '""', '"zz"'], ['"_"', '"$&$$"'])),
    ],
  );
});

test("a text and the array of its parts", () => {
  agree(
    `
    export function split(t: string, s: string): string[] { return t.split(s); }
    export function points(t: string): i32[] { return codePoints(t); }
    export function point(c: i32): string { return fromCodePoint(c); }
    export function unit(c: i32): string { return String.fromCharCode(c); }
    export function wideUnit(c: u32): string { return String.fromCharCode(c); }
    `,
    [
      ...over("split", ['"b"', '""', '"zz"']),
      ...over("points"),
      ...["65", "128512", "-1", "55296", "1114112"].map((code): Call => ["point", code]),
      ...["65", "233", "65601", "-65471"].map((code): Call => ["unit", code]),
      ["wideUnit", "4294901825"],
    ],
  );
});

test("an argument JavaScript throws for stops the program, also when the result is not used", () => {
  agree(
    `
    export function repeat(t: string, n: i32): string { return t.repeat(n); }
    export function dropped(t: string, n: i32): i32 { t.repeat(n); return 1; }
    export function digits(x: f64, n: i32): string { return x.toFixed(n); }
    export function radix(x: i32, n: i32): string { return x.toString(n); }
    `,
    [["repeat", '"ab"', "-1"], ["dropped", '"ab"', "-1"], ["dropped", '"ab"', "2"], ["digits", "1.5", "-1"], ["digits", "1.5", "101"], ["radix", "7", "1"], ["radix", "7", "37"]],
  );
});

test("a character code outside the text stops the program", () => {
  const { call } = lower(`export function code(t: string, i: i32): i32 { return t.charCodeAt(i); }`);
  expect(() => call("code", '"ab"', "2")).toThrow("outside the text");
  expect(() => call("code", '"ab"', "-1")).toThrow("outside the text");
});

test("the characters of a text as an array", () => {
  agree(`export function chars(t: string): string[] { return [...t]; }`, over("chars"));
});
