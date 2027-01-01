// The runtime operations without fixture rows, and the list of all of them.

import { describe, expect, test } from "bun:test";
import { op, rv } from "../../../microts/compiler/mir/builder.ts";
import { knownRtOps, rtImpl } from "../../../microts/compiler/mir/interp-rt/index.ts";
import { RT_OPS, type RtOp } from "../../../microts/compiler/mir/rtops.ts";
import type { TyId } from "../../../microts/compiler/support/ids.ts";
import { field, literals, object } from "../types/helpers.ts";
import { Kit } from "../mir/verify-kit.ts";
import { readRows } from "./rows.ts";
import { expectTrap, RecordingHost, type Run, runValid, trapOf } from "./run.ts";

/** The operations a test of this file calls by name. */
const HERE: readonly RtOp[] = ["text.append", "text.toCap", "seq.toCap", "seq.fromCap", "seq.copyRangeWithin", "seq.copyRectWithin", "text.enumName", "seq.withCapacity", "seq.capacity", "val.default", "host.log", "host.random", "host.now"];
/** The operations on state that a later wave adds. An operation leaves this list when it gets an implementation. */
const LATER: readonly RtOp[] = ["cell.notify", "cell.track", "unit.erase", "unit.cast"];
const FIXTURES = ["num.tsv", "text.tsv", "format.tsv", "seq.tsv", "math-approximate.tsv"];

test("every operation has an implementation with a test, or is on the list of a later wave", () => {
  const all = Object.keys(RT_OPS).sort();
  const withRows = FIXTURES.flatMap((file) => readRows(file).map((row) => row.op.split(":")[0] ?? ""));
  expect([...new Set<string>([...withRows, ...HERE, ...LATER])].sort()).toEqual(all);
  expect([...knownRtOps()].sort() as string[]).toEqual(all);
  expect(knownRtOps().filter((name) => rtImpl(name).kind === "later")).toEqual([...LATER]);
});

/** A function `f` that returns one operation on its parameters. */
function operation(k: Kit, name: RtOp, args: readonly TyId[], ret: TyId, options: ConstructorParameters<typeof Run>[2] = {}): Run {
  const program = k.body(
    (f, ...params) => {
      const result = f.let(ret, rv.rt(name, params.map((param) => f.read(param)), ret));
      f.ret(f.read(result));
    },
    { params: args, ret },
  );
  return runValid(program, k.t, options);
}

/** A function `f` that applies an operation to a copy of its first parameter and returns the result and the copy. */
function change(k: Kit, name: RtOp, target: TyId, args: readonly TyId[], result: TyId): Run {
  const both = k.t.tuple([result, target]);
  const program = k.body(
    (f, first, ...rest) => {
      const copy = f.let(target, rv.use(f.read(first)), "copy", { mutable: true });
      const returned = f.let(result, rv.rt(name, [f.read(copy), ...rest.map((param) => f.read(param))], result));
      const pair = f.let(both, k.t.get(both).kind === "fixed" ? rv.fixed(both, [f.read(returned), f.read(copy)]) : rv.tuple(both, [f.read(returned), f.read(copy)]));
      f.ret(f.read(pair));
    },
    { params: [target, ...args], ret: both },
  );
  return runValid(program, k.t);
}

describe("text", () => {
  test("append adds the formatted operands to the place", () => {
    const k = new Kit();
    const run = change(k, "text.append", k.t.str, [k.t.i32, k.t.f32, k.t.bool], k.t.unit);
    expect(run.call("f", '"a"', "-1", "0.5", "true")).toBe('[undefined,"a-10.5true"]');
  });

  test("the name of an enum variant is the text of its literal", () => {
    const k = new Kit();
    const level = literals(k.t, "low", "high");
    const code = literals(k.t, 1, 2);
    for (const [ty, name] of [[level, "Level"], [code, "Code"]] as const) {
      const def = k.t.get(ty);
      if (def.kind === "enum") k.b.addEnum({ def: def.def, name, variantNames: ["A", "B"] });
    }
    k.fn({ name: "g", params: [{ name: "of", ty: code }], ret: k.t.str }, (f, of) => {
      const name = f.let(k.t.str, rv.rt("text.enumName", [f.read(of)], k.t.str));
      f.ret(f.read(name));
    });
    const run = operation(k, "text.enumName", [level], k.t.str);
    expect(run.call("f", '"high"')).toBe('"high"');
    expect(run.call("g", "2")).toBe('"2"');
  });

  test("a string with a capacity counts bytes of UTF-8", () => {
    const k = new Kit();
    const buffer = k.t.cap(k.t.str, 4);
    const run = change(k, "text.append", buffer, [k.t.str], k.t.unit);
    expect(run.call("f", '"ab"', '"\u00e9"')).toBe('[undefined,"ab\u00e9"]');
    const caught = trapOf(() => run.call("f", '"abc"', '"\u00e9"'));
    expect([caught.reason, caught.message]).toEqual(["runtime", "capacity 4 exceeded"]);
  });

  test("an argument JavaScript rejects, and a position without a character, stop the program", () => {
    for (const [name, args, ret, given, reason] of [
      ["text.repeat", ["str", "i32"], "str", ['"ab"', "-1"], "runtime"],
      ["text.toFixed", ["f64", "i32"], "str", ["1.5", "101"], "runtime"],
      ["text.toFixed", ["f64", "i32"], "str", ["1.5", "-1"], "runtime"],
      ["text.charCodeAt", ["str", "i32"], "i32", ['"ab"', "2"], "index-out-of-range"],
      ["text.charCodeAt", ["str", "i32"], "i32", ['"ab"', "-1"], "index-out-of-range"],
    ] as const) {
      const k = new Kit();
      expectTrap(reason, () => operation(k, name, args.map((ty) => k.t[ty]), k.t[ret]).call("f", ...given));
    }
  });

  test("a radix outside 2 to 36 and a result without bound stop the program", () => {
    const k = new Kit();
    expectTrap("runtime", () => operation(k, "text.fromIntRadix", [k.t.i32, k.t.i32], k.t.str).call("f", "10", "37"));
    const other = new Kit();
    expectTrap("runtime", () => operation(other, "text.repeat", [other.t.str, other.t.i32], other.t.str).call("f", '"ab"', "2147483647"));
  });
});

describe("seq", () => {
  test("withCapacity is an empty array, and filled stops for a length without bound", () => {
    const k = new Kit();
    expect(operation(k, "seq.withCapacity", [k.t.i32], k.t.array(k.t.str)).call("f", "8")).toBe("[]");
    const other = new Kit();
    expectTrap("runtime", () => operation(other, "seq.filled", [other.t.i32, other.t.bool], other.t.array(other.t.bool)).call("f", "2147483647", "true"));
  });

  test("a buffer has its declared capacity, and a write beyond it stops the program", () => {
    const k = new Kit();
    const buffer = k.t.cap(k.t.array(k.t.i32), 3);
    expect(operation(k, "seq.capacity", [buffer], k.t.i32).call("f", "[1]")).toBe("3");
    for (const [name, args, given] of [
      ["seq.push", ["i32"], ["9"]],
      ["seq.unshift", ["i32"], ["9"]],
      ["seq.insert", ["i32", "i32"], ["1", "9"]],
    ] as const) {
      const other = new Kit();
      const run = change(other, name, other.t.cap(other.t.array(other.t.i32), 3), args.map(() => other.t.i32), other.t.unit);
      expect(run.call("f", "[1,2]", ...given).startsWith("[undefined,[")).toBe(true);
      expectTrap("runtime", () => run.call("f", "[1,2,3]", ...given));
    }
  });

  test("a value gets a capacity when it fits, and loses it", () => {
    const k = new Kit();
    const buffer = k.t.cap(k.t.array(k.t.str), 2);
    const run = operation(k, "seq.toCap", [k.t.array(k.t.str)], buffer);
    expect(run.call("f", '["a","b"]')).toBe('["a","b"]');
    expectTrap("runtime", () => run.call("f", '["a","b","c"]'));
    const back = new Kit();
    expect(operation(back, "seq.fromCap", [back.t.cap(back.t.array(back.t.str), 2)], back.t.array(back.t.str)).call("f", '["a"]')).toBe('["a"]');
    const text = new Kit();
    const short = operation(text, "text.toCap", [text.t.str], text.t.cap(text.t.str, 3));
    expect(short.call("f", '"aé"')).toBe('"aé"');
    expectTrap("runtime", () => short.call("f", '"aaé"'));
  });

  test("a copy within one array reads what it held before", () => {
    const k = new Kit();
    const { i32 } = k.t;
    const range = change(k, "seq.copyRangeWithin", k.t.array(i32), [i32, i32, i32, k.t.option(i32)], k.t.unit);
    expect(range.call("f", "[1,2,3,4]", "1", "0", "3", "undefined")).toBe("[undefined,[1,1,2,3]]");
    expect(range.call("f", "[1,2,3,4]", "1", "0", "3", "2")).toBe("[undefined,[1,1,3,3]]");
    const other = new Kit();
    const int = other.t.i32;
    const rect = change(other, "seq.copyRectWithin", other.t.array(int), [int, int, int, int, int, int, other.t.option(int)], other.t.unit);
    expect(rect.call("f", "[1,2,3,4]", "2", "2", "0", "2", "2", "1", "undefined")).toBe("[undefined,[1,2,1,2]]");
  });

  test("removal from an array of options gives the element itself", () => {
    const k = new Kit();
    const elem = k.t.option(k.t.i32);
    const pop = change(k, "seq.pop", k.t.array(elem), [], elem);
    expect(pop.call("f", "[1,undefined]")).toBe("[undefined,[1]]");
    expect(pop.call("f", "[undefined,1]")).toBe("[1,[undefined]]");
    expect(pop.call("f", "[]")).toBe("[undefined,[]]");
    const other = new Kit();
    const list = other.t.array(other.t.option(other.t.i32));
    const copy = change(other, "seq.copyRange", list, [other.t.i32, list, other.t.i32, other.t.i32, other.t.option(other.t.i32)], other.t.unit);
    expect(copy.call("f", "[1,2,3]", "0", "[7,undefined,8]", "0", "3", "8")).toBe("[undefined,[7,undefined,3]]");
    expect(copy.call("f", "[1,2,3]", "0", "[7,undefined,8]", "0", "3", "undefined")).toBe("[undefined,[7,undefined,8]]");
  });

  test("an array of values without content", () => {
    const k = new Kit();
    const pop = change(k, "seq.pop", k.t.array(k.t.unit), [], k.t.unit);
    expect(pop.call("f", "[undefined,undefined]")).toBe("[undefined,[undefined]]");
  });
});

test("the default value of each type", () => {
  const defaults: readonly (readonly [ty: (k: Kit) => TyId, text: string])[] = [
    [(k) => k.t.unit, "undefined"],
    [(k) => k.t.bool, "false"],
    [(k) => k.t.i64, "0"],
    [(k) => k.t.f32, "0"],
    [(k) => k.t.str, '""'],
    [(k) => k.t.option(k.t.str), "undefined"],
    [(k) => k.t.array(k.t.str), "[]"],
    [(k) => k.t.fixed(k.t.i32, 3), "[0,0,0]"],
    [(k) => k.t.tuple([k.t.i32, k.t.str]), '[0,""]'],
    [(k) => k.t.cap(k.t.array(k.t.i32), 2), "[]"],
    [(k) => {
      const ty = object(k.t, [field("x", k.t.i32), field("name", k.t.option(k.t.str))]);
      const def = k.t.get(ty);
      return def.kind === "object" ? k.b.addStructOf(def.shape, "Point") : ty;
    }, "{x:0}"],
    [(k) => {
      const ty = literals(k.t, "first", "second");
      const def = k.t.get(ty);
      return def.kind === "enum" ? k.b.addEnum({ def: def.def, name: "Order", variantNames: ["First", "Second"] }) : ty;
    }, '"first"'],
  ];
  for (const [ty, text] of defaults) {
    const k = new Kit();
    expect(operation(k, "val.default", [], ty(k)).call("f")).toBe(text);
  }
});

describe("host", () => {
  /** A program whose function `f` holds the host capability. */
  function hosted(ret: (k: Kit) => TyId, name: RtOp, host: RecordingHost): Run {
    const k = new Kit();
    const cap = k.b.addCap("host", { kind: "host" });
    const fn = k.fn({ name: "f", ret: ret(k) }, (f) => {
      const args = name === "host.log" ? [f.str("at "), op.float(0.1, k.t.f32), f.str(" "), f.bool(true)] : [];
      if (ret(k) === k.t.unit) return f.eval(rv.rt(name, args, k.t.unit));
      f.ret(f.read(f.let(ret(k), rv.rt(name, args, ret(k)))));
    });
    k.uses(fn, [cap, "exclusive"]);
    return runValid(k.finish(), k.t, { host });
  }

  test("log joins the formatted operands into one command", () => {
    const host = new RecordingHost();
    hosted((k) => k.t.unit, "host.log", host).call("f");
    expect(host.logs).toEqual(["at 0.1 true"]);
  });

  test("random has the precision of its type, and now converts to it", () => {
    const host = new RecordingHost({ randoms: [0.1, 0.7], clock: 1234.75 });
    expect(hosted((k) => k.t.f32, "host.random", host).call("f")).toBe(String(Math.fround(0.1)));
    expect(hosted((k) => k.t.f64, "host.random", host).call("f")).toBe("0.7");
    expect(hosted((k) => k.t.f64, "host.now", host).call("f")).toBe("1234.75");
    expect(hosted((k) => k.t.i32, "host.now", host).call("f")).toBe("1234");
  });
});
