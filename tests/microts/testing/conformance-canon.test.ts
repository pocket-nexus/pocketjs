import { describe, expect, test } from "bun:test";
import { canon, CanonError } from "../../../microts/compiler/testing/canon.ts";
import { comparableText, formatObservation, parseObservation } from "../../../microts/compiler/testing/observation.ts";
import type { Observation } from "../../../microts/compiler/testing/observation.ts";

describe("canon", () => {
  const values: readonly (readonly [unknown, string])[] = [
    [undefined, "undefined"],
    [true, "true"],
    [false, "false"],
    [0, "0"],
    [-0, "0"],
    [1.0, "1"],
    [-12, "-12"],
    [0.1, "0.1"],
    [Math.fround(0.1), "0.10000000149011612"],
    [1e20, "100000000000000000000"],
    [1e21, "1e+21"],
    [1e-6, "0.000001"],
    [1e-7, "1e-7"],
    [5e-324, "5e-324"],
    [Number.MAX_SAFE_INTEGER, "9007199254740991"],
    [NaN, "NaN"],
    [Infinity, "Infinity"],
    [-Infinity, "-Infinity"],
    ["", '""'],
    ['a"b\\c/', '"a\\"b\\\\c/"'],
    ["\b\t\n\f\r\u0000\u001f\u007f", '"\\b\\t\\n\\f\\r\\u0000\\u001f\u007f"'],
    ["é\u2028\u{1f600}", '"é\u2028\u{1f600}"'],
    ["\ud800", '"\\ud800"'],
    [[], "[]"],
    [[1, [-0, "x"], undefined], '[1,[0,"x"],undefined]'],
    [new Array(2), "[undefined,undefined]"],
    [{}, "{}"],
    [{ b: 1, a: { d: [true], c: "s" } }, '{a:{c:"s",d:[true]},b:1}'],
    [{ a: undefined, b: [undefined] }, "{b:[undefined]}"],
    [{ $x: 1, _y: 2, Z: 3, a1: 4 }, "{$x:1,Z:3,_y:2,a1:4}"],
    [{ "a:b": 1, "2": 2, "": 3, é: 4 }, '{"":3,"2":2,"a:b":1,"é":4}'],
    // Without quotes these two would have one text.
    [{ "a:1,b": 2 }, '{"a:1,b":2}'],
    [{ a: 1, b: 2 }, "{a:1,b:2}"],
    [{ "b\nc": 1, "x\ud83d": 2, "a\n": 3, "9a": 4, "$": 5 }, '{$:5,"9a":4,"a\\n":3,"b\\nc":1,"x\\ud83d":2}'],
    // U+1F600 starts with the code unit D83D, which is below FF21.
    [{ "\uff21": 1, "\u{1f600}": 2 }, '{"\u{1f600}":2,"\uff21":1}'],
  ];
  for (const [i, [value, text]] of values.entries()) {
    test(`value ${i}: ${JSON.stringify(text)}`, () => expect(canon(value)).toBe(text));
  }

  test("an instance of a class starts with the name in the declaration", () => {
    class Point {
      static count = 0;
      readonly #secret = 1;
      y = 2;
      x: number | undefined = undefined;
      get sum(): number { return this.y + this.#secret; }
    }
    class Named { static name = "other"; inner = new Point(); }
    class Derived extends Point { z = [new Named()]; }
    const Variable = class { a = 1; };
    const Alias = class Inner { a = 1; };
    expect(canon(new Point())).toBe("Point{y:2}");
    expect(canon([new Named()])).toBe("[Named{inner:Point{y:2}}]");
    expect(canon(new Derived())).toBe("Derived{y:2,z:[Named{inner:Point{y:2}}]}");
    // The name of a variable is not one of the class.
    expect(canon(new Variable())).toBe("{a:1}");
    expect(canon(new Alias())).toBe("Inner{a:1}");
  });

  test("null has a text, and its key is written", () => {
    expect(canon(null)).toBe("null");
    expect(canon([1, null, undefined])).toBe("[1,null,undefined]");
    expect(canon({ b: null, a: undefined, c: "null" })).toBe('{b:null,c:"null"}');
  });

  test("the same object in two fields is not a cycle", () => {
    const shared = [1];
    expect(canon({ a: shared, b: shared })).toBe("{a:[1],b:[1]}");
  });

  test("a symbol property that is not enumerable is ignored", () => {
    const value = Object.defineProperty({ a: 1 }, Symbol("bookkeeping"), { value: {} });
    expect(canon(value)).toBe("{a:1}");
  });

  const cyclic: unknown[] = [];
  cyclic.push({ self: cyclic });
  const unsupported: readonly (readonly [string, unknown, string])[] = [
    ["a function", canon, "a function has no canonical text (at value)"],
    ["a symbol", Symbol("s"), "a symbol has no canonical text (at value)"],
    ["a bigint", 1n, "a bigint has no canonical text (at value)"],
    ["a map", new Map(), "an instance of a class"],
    ["a promise", Promise.resolve(1), "an instance of a class"],
    ["a boxed number", Object(1), "an instance of a class"],
    ["an array subclass", new (class L extends Array<number> {})(), "an instance of a class"],
    ["an object without prototype", Object.create(null), "an instance of a class"],
    ["a symbol key", { [Symbol.iterator]: 1 }, "an object with a symbol key"],
    ["a cycle", cyclic, "a reference to an enclosing object has no canonical text (at value[0].self)"],
  ];
  for (const [name, value, message] of unsupported) {
    test(`${name} throws`, () => {
      expect(() => canon(value)).toThrow(CanonError);
      expect(() => canon(value)).toThrow(message);
    });
  }
});

describe("observation text", () => {
  const observations: readonly (readonly [Observation, string])[] = [
    [{ kind: "result", fn: "case_a", text: '{s:"a b"}' }, 'result case_a {s:"a b"}'],
    [{ kind: "probe", fn: "case_a", name: "items", text: '["x y"]' }, 'probe case_a items ["x y"]'],
    [{ kind: "log", fn: "init", text: 'a\n"b"' }, 'log init "a\\n\\"b\\""'],
    [{ kind: "log", fn: "case_a", text: "" }, 'log case_a ""'],
    [{ kind: "trap", fn: "case_a", message: "no such item" }, 'trap case_a "no such item"'],
  ];
  for (const [observation, line] of observations) {
    test(line, () => {
      expect(formatObservation(observation)).toBe(line);
      expect(parseObservation(line)).toEqual(observation);
    });
  }

  test("lines that are not observations", () => {
    for (const line of ["", "hello", "result", "result case_a", "probe case_a items", "log case_a text", "log case_a 1", "frame case_a x"]) {
      expect(parseObservation(line)).toBeUndefined();
    }
  });

  test("a trap is compared without its message", () => {
    expect(comparableText({ kind: "trap", fn: "case_a", message: "x" })).toBe("trap case_a");
  });
});
