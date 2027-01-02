// The canonical text of typed values, against the definition in testing/canon.ts, and the
// way back from the text to the value.

import { describe, expect, test } from "bun:test";
import { CanonParseError, Interpreter } from "../../../microts/compiler/mir/interp.ts";
import { NONE, type Value } from "../../../microts/compiler/mir/interp-value.ts";
import type { TyId } from "../../../microts/compiler/support/ids.ts";
import { canon } from "../../../microts/compiler/testing/canon.ts";
import { classDecl, field, instance, literals, variant } from "../types/helpers.ts";
import { Kit } from "../mir/verify-kit.ts";
import { bugOf, RecordingHost } from "./run.ts";

const k = new Kit();
const { t } = k;
const enumOf = (name: string, ...values: readonly (string | number | boolean)[]): TyId => {
  const ty = literals(t, ...values);
  const def = t.get(ty);
  return def.kind === "enum" ? k.b.addEnum({ def: def.def, name, variantNames: values.map((_, i) => `V${i}`) }) : ty;
};
const level = enumOf("Level", "low", 'a "b"', "low,high");
const code = enumOf("Code", 1, -2, 1.5);
const point = k.b.addStructOf(t.internShape([field("y", t.f64), field("x", t.option(t.i32)), field("a b", t.str), field("\u{1f600}", t.bool), field("none", t.unit)]), "Point");
const classOf = (ty: TyId, name: string): TyId => {
  const def = t.get(ty);
  return def.kind === "object" ? k.b.addStructOf(def.shape, name) : ty;
};
const meter = classOf(instance(t, classDecl("Meter"), [field("b", t.i32), field("#a", t.str), field("a", t.option(t.i32))]), "Meter_1");
const nameless = classOf(instance(t, { ...classDecl("(anonymous class)", [], 1), kind: "anonymous-class" }, [field("b", t.i32)]), "Nameless");
const plain = classOf(instance(t, classDecl("Plain", [], 2), [field("b", t.i32), field("a", t.option(t.i32))]), "Plain_1");
const members = [variant(t, "circle", field("r", t.f64)), variant(t, "rect", field("size", t.tuple([t.i32, t.f64])))];
for (const { tag, shape } of members) {
  enumOf(`Tag_${tag}`, tag);
  k.b.addStructOf(shape, `Shape_${tag}`);
}
const shape = k.b.addUnion({ def: t.internUnion("kind", members), name: "Shape", variantNames: ["Circle", "Rect"] });
const id = k.b.addNewtype({ def: t.internNewtype("Id", t.str), name: "Id" });
const single = t.sum(k.b.addSum("Step", "closure-set", [{ name: "one", fields: [] }]));
const interp = new Interpreter(k.finish(), t, new RecordingHost());

const VALUES: readonly (readonly [name: string, ty: TyId, values: readonly unknown[]])[] = [
  ["bool", t.bool, [true, false]],
  ["i32", t.i32, [0, -1, 2 ** 31 - 1, -(2 ** 31)]],
  ["f64", t.f64, [0, 0.1, -1e-7, 1e21, 123456789.125, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.MIN_VALUE]],
  ["f32", t.f32, [Math.fround(0.1), 1.5]],
  ["str", t.str, ["", "a b", '"\\', "\n\t\u0001\u007f\u2028", "\u00e9\u{1f600}", "{a:1}"]],
  ["unit", t.unit, [undefined]],
  ["option", t.option(t.str), [undefined, "undefined"]],
  ["array", t.array(t.array(t.option(t.i32))), [[], [[]], [[1, undefined], [undefined]]]],
  ["tuple", t.tuple([t.i32, t.str, t.bool]), [[1, "],[", true]]],
  ["cap", t.cap(t.array(t.i32), 4), [[1, 2]]],
  ["string literals", level, ["low", 'a "b"', "low,high"]],
  ["number literals", t.array(code), [[1, -2, 1.5]]],
  ["struct", point, [{ y: 1, x: 2, "a b": "}", "\u{1f600}": true, none: undefined }, { y: Number.NaN, x: undefined, "a b": "", "\u{1f600}": false, none: undefined }]],
  ["union", t.array(shape), [[{ kind: "circle", r: 1.5 }, { kind: "rect", size: [3, 0.5] }]]],
  ["newtype", id, ["id"]],
];

describe("the text of a value", () => {
  for (const [name, ty, values] of VALUES) {
    test(`${name}: equals the definition, and reads back`, () => {
      for (const value of values) {
        const text = canon(value);
        const parsed = interp.parse(text, ty);
        expect(interp.text({ value: parsed, ty })).toBe(text);
      }
    });
  }

  test("an instance has the name of its class and no private name", () => {
    const fields = new Map<string, Value>([["b", 2], ["#a", "secret"], ["a", NONE]]);
    expect(interp.text({ value: { kind: "struct", fields }, ty: meter })).toBe("Meter{b:2}");
    expect(interp.text({ value: { kind: "struct", fields: new Map([["b", 2]]) }, ty: nameless })).toBe("{b:2}");
    for (const text of ["Plain{a:1,b:2}", "Plain{b:2}"]) expect(interp.text({ value: interp.parse(text, plain), ty: plain })).toBe(text);
  });

  test("-0 has the text of 0", () => expect(interp.text({ value: -0, ty: t.f64 })).toBe("0"));

  test("an integer of 64 bits keeps all its digits", () => {
    expect(interp.parse("-9223372036854775808", t.i64)).toBe(-(2n ** 63n));
    expect(interp.text({ value: interp.parse("18446744073709551615", t.u64), ty: t.u64 })).toBe("18446744073709551615");
  });

  test("a value that is not data has none", () => {
    expect(bugOf(() => interp.text({ value: { kind: "sum", variant: "one", fields: new Map() }, ty: single }))).toContain("has no canonical text");
  });
});

test("a text that is not one of the type is rejected", () => {
  const wrong: readonly (readonly [TyId, string])[] = [
    [t.i32, ""], [t.i32, "1.5"], [t.i32, "2147483648"], [t.u8, "-1"], [t.i32, "1 "], [t.bool, "yes"],
    [t.str, "a"], [t.str, '"a'], [t.array(t.i32), "[1,]"], [t.array(t.i32), "[1"], [t.fixed(t.i32, 2), "[1]"],
    [t.cap(t.array(t.i32), 1), "[1,2]"], [level, '"none"'], [point, "{y:1}"], [point, '{"a b":"",q:1,y:1,"\u{1f600}":true}'],
    [shape, '{kind:"oval"}'],
    [plain, "{b:2}"], [plain, "Other{b:2}"], [point, 'Point{"a b":"",y:1,"\u{1f600}":true}'], [nameless, "Nameless{b:2}"], [meter, 'Meter{"#a":"x",b:2}'],
  ];
  for (const [ty, text] of wrong) {
    let caught: unknown;
    try {
      interp.parse(text, ty);
    } catch (e) {
      caught = e;
    }
    expect([text, caught instanceof CanonParseError]).toEqual([text, true]);
  }
});
