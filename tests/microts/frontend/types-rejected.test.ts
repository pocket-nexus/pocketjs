import { describe, expect, test } from "bun:test";
import { type DefId, idOf } from "../../../microts/compiler/support/ids.ts";
import { typesFixture } from "./types-fixture.ts";

const f = typesFixture(`
  declare const any1: any; declare const unknown1: unknown; declare const nul: null; declare const orNull: string | null;
  declare const big: bigint; declare const sym: symbol; declare const obj: object; declare const fun: Function;
  declare const map: Map<string, i32>; declare const set: Set<i32>; declare const weak: WeakMap<object, i32>;
  declare const date: Date; declare const re: RegExp;
  declare const open: Record<string, i32>; declare const index: { [key: string]: i32 };
  declare const mixed: string | i32; declare const objects: { a: i32 } | { b: i32 }; declare const partly: "a" | i32[];
  declare const flagged: { ok: true; n: i32 } | { ok: true; s: string } | { ok: false }; declare const wideTag: { ok: boolean; n: i32 } | { ok: false };
  interface L1 { kind: "same"; a: i32 } interface L2 { kind: "same"; b: i32 } interface L3 { kind: "other" }
  declare const clash: L1 | L2 | L3;
  declare const crossed: string & { length2: i32 }; declare const required: string & { readonly __newtype: "Name" };
  declare const twoUnits: i32 & Px; declare const callableObject: (() => i32) & { n: i32 };
  class Base { a: i32 = 0 } class Derived extends Base { b: i32 = 0 } declare const derived: Derived;
  declare const size: 1 | 2; declare const wideCap: Cap<string, number>; declare const zeroCap: Cap<string, 0>; declare const tupleCap: Cap<[i32, i32], 4>;
  declare const generic: <T>(value: T) => T; declare const overloaded: { (a: i32): i32; (a: string): string };
  declare const withProps: { (): i32; n: i32 }; declare const ctor: typeof Base;
  declare const pattern: \`id-\${string}\`; declare const optionalTuple: [i32, string?]; declare const restTuple: [i32, ...string[]];
  declare function compute(): i32; enum Computed { A = compute() } declare const computed: Computed;
  declare const symbolKey: unique symbol; declare const keyed: { [symbolKey]: i32 };
  declare const keyedRecord: Record<typeof symbolKey | "a", i32>; enum NotFinite { A = 1, B = 0 / 0 } declare const notFinite: NotFinite;
  declare const cancellable: Promise<i32> & { cancel: () => void }; declare const capOfCap: Cap<Cap<string, 8>, 4>;
  enum Num { A, B } enum Other { A, B } declare const byNumber: { k: Num.A; n: i32 } | { k: Other.A };

  interface Bad { fine: i32; wrong: any } declare const bad1: Bad; declare const bad2: Bad; declare const badList: { inner: Bad[] };
  interface Box<T> { value: T } declare const boxAny: Box<any>; declare const boxDate: Box<Date>;
  declare const two: { a: any; b: Map<i32, i32> };
  function inner<T extends { a: i32 }>(t: T): void {
    type Part = Partial<T>; type Got = T["a"]; type Cond = T extends string ? 1 : 2;
    let part: Part; let got: Got; let cond: Cond; let meet: T & { b: i32 }; let either: T | i32;
  }
`);

test.each([
  ["any1", "MT1031 | any"],
  ["unknown1", "MT1031 | unknown"],
  ["nul", "MT1033 | null"],
  ["orNull", "MT1033 | string | null"],
  ["big", "MT1033 | bigint"],
  ["sym", "MT1033 | symbol"],
  ["obj", "MT1033 | object"],
  ["fun", "MT1033 | Function"],
  ["map", "MT1033 | Map<string, i32>"],
  ["set", "MT1033 | Set<i32>"],
  ["weak", "MT1033 | WeakMap<object, i32>"],
  ["date", "MT1033 | Date"],
  ["re", "MT1033 | RegExp"],
  ["keyed", "MT1033 | { [symbolKey]: i32 } | [symbolKey]: i32"],
  ["keyedRecord", `MT1033 | Record<typeof symbolKey | "a", i32>`],
  ["notFinite", "MT1044 | NotFinite"],
  ["cancellable", "MT1034 | Promise<i32> & { cancel: () => void }"],
  ["capOfCap", "MT1038 | Cap<Cap<string, 8>, 4>"],
  ["byNumber", "MT1036 | { k: Num.A; n: i32 } | { k: Other.A } | k: Num.A; | k: Other.A"],
  ["open", "MT1030 | Record<string, i32>"],
  ["index", "MT1030 | { [key: string]: i32 } | [key: string]: i32"],
  ["mixed", "MT1032 | string | i32"],
  ["objects", "MT1032 | { a: i32 } | { b: i32 }"],
  ["partly", `MT1032 | "a" | i32[]`],
  ["flagged", "MT1036 | { ok: true; n: i32 } | { ok: true; s: string } | { ok: false } | ok: true; | ok: true;"],
  ["wideTag", "MT1032 | { ok: boolean; n: i32 } | { ok: false }"],
  ["clash", `MT1036 | L1 | L2 | L3 | kind: "same"; | kind: "same";`],
  ["crossed", "MT1034 | string & { length2: i32 }"],
  ["required", `MT1034 | string & { readonly __newtype: "Name" }`],
  ["twoUnits", "MT1034 | i32 & Px"],
  ["callableObject", "MT1034 | (() => i32) & { n: i32 }"],
  ["derived", "MT1037 | Derived | extends Base"],
  ["wideCap", "MT1038 | Cap<string, number>"],
  ["zeroCap", "MT1038 | Cap<string, 0>"],
  ["tupleCap", "MT1038 | Cap<[i32, i32], 4>"],
  ["generic", "MT1039 | <T>(value: T) => T"],
  ["overloaded", "MT1043 | { (a: i32): i32; (a: string): string }"],
  ["withProps", "MT1043 | { (): i32; n: i32 }"],
  ["ctor", "MT1043 | typeof Base"],
  ["pattern", "MT1040 | `id-${string}`"],
  ["optionalTuple", "MT1041 | [i32, string?]"],
  ["restTuple", "MT1041 | [i32, ...string[]]"],
  ["computed", "MT1044 | Computed"],
])("%s", (name, expected) => {
  expect(f.lower(name)).toBe(f.types.error);
  expect(f.diagnostics()).toEqual([expected]);
  // The same type at the same place.
  expect(f.lower(name)).toBe(f.types.error);
  expect(f.diagnostics()).toEqual([]);
});

test("every rejection says what to write instead", () => {
  const silent = f.session.diagnostics.all().filter((d) => d.help === undefined);
  expect(silent.map((d) => d.message)).toEqual([
    "a capacity applies to a string or an array, not to `Cap<string, 8>`",
    "a capacity applies to a string or an array, not to `[i32, i32]`",
  ]);
});

describe("a problem inside a type", () => {
  test("names the property and keeps the rest of the type", () => {
    expect(f.show("bad1", { expand: true })).toBe("{ fine: i32; wrong: <error> }");
    expect(f.diagnostics()).toEqual(["MT1031 | Bad | wrong: any"]);
  });

  test("of one declared property is reported once", () => {
    expect(f.lower("bad2")).toBe(f.lower("bad1"));
    f.lower("badList");
    expect(f.diagnostics()).toEqual([]);
  });

  test("that comes from a type argument is reported at each use", () => {
    f.lower("boxAny");
    f.lower("boxDate");
    expect(f.diagnostics()).toEqual(["MT1031 | Box<any> | value: T", "MT1033 | Box<Date> | value: T"]);
    const at = f.node("size");
    f.lowering.lower(f.checker.getTypeFromTypeNode(f.annotation("boxAny")), at);
    expect(f.diagnostics()).toEqual(["MT1031 | size: 1 | 2 | value: T"]);
  });

  test("every problem of a type is reported", () => {
    f.lower("two");
    expect(f.diagnostics()).toEqual([
      "MT1031 | { a: any; b: Map<i32, i32> } | a: any;",
      "MT1033 | { a: any; b: Map<i32, i32> } | b: Map<i32, i32>",
    ]);
  });
});

test("types that depend on a type parameter", () => {
  const T = f.checker.getTypeFromTypeNode(f.annotation("t")).getSymbol();
  if (T === undefined) throw new Error("no type parameter");
  f.lowering.withTypeParams(new Map([[T, idOf<DefId>(1)]]), () => {
    for (const name of ["part", "got", "cond", "meet", "either"]) expect(f.lower(name)).toBe(f.types.error);
  });
  expect(f.diagnostics().map((text) => text.slice(0, 6))).toEqual(["MT1040", "MT1040", "MT1040", "MT1034", "MT1032"]);
});
