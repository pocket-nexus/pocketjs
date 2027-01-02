// Nodes whose form depends on the type argument: arguments that contain `undefined`, the
// argument `never`, properties read through a constraint, and operations an argument does
// not have.

import { describe, expect, test } from "bun:test";
import type { HirExpr } from "../../../microts/compiler/hir/nodes.ts";
import { verifyHir } from "../../../microts/compiler/hir/verify.ts";
import type { LocalId, TyId } from "../../../microts/compiler/support/ids.ts";
import { type FnKit, Kit, type ParamSpec, type Sample, SPAN } from "../hir/kit.ts";
import { field, literals, object, optional, variant } from "../types/helpers.ts";
import { at, generic, issues, program, run, runRejected, runValid } from "./instantiate-kit.ts";

interface Case {
  readonly arg: (k: Kit) => TyId;
  readonly extends?: (k: Kit) => TyId;
  readonly params: (k: Kit, T: TyId) => readonly ParamSpec[];
  readonly body: (k: Kit, f: FnKit, T: TyId, ...params: LocalId[]) => void;
}

/** `function subject<T>(…): void { … }`, which an exported function with the same parameters calls at `arg`. */
function at1(c: Case): Sample {
  return program((k, m) => {
    const limit = c.extends === undefined ? {} : { extends: c.extends(k) };
    const subject = generic(k, m.id, null, "subject", { of: ["T"], ...limit, sig: (T) => ({ params: c.params(k, T), ret: k.t.unit }) }, (T) => (f, ...params) => c.body(k, f, T, ...params));
    m.item("subject", false, subject);
    const arg = c.arg(k);
    m.fn("main", { exported: true, params: c.params(k, arg) }, (f, ...locals) => {
      f.do(k.call(k.b.fnRef(subject, at(900), [arg]), ...locals.map((local) => k.local(local))));
    });
  });
}

/** The statements of the instance, without ids. */
function lines(sample: Sample): string[] {
  const result = runValid(sample);
  return body(result.print(result.names.find((name) => name.startsWith("subject")) ?? "subject"));
}

function body(text: string): string[] {
  return text.split("\n").slice(1, -1).map((line) => line.trim().replaceAll(/[#@]\d+/g, ""));
}

const items = (k: Kit, T: TyId): readonly ParamSpec[] => [["items", k.t.array(T)], ["value", T]];

describe("an argument that contains undefined", () => {
  const forms = (k: Kit, f: FnKit, T: TyId, list: LocalId, value: LocalId): void => {
    const read = (): HirExpr => k.index(k.local(list), k.i32(0));
    f.const("present", k.some(k.local(value)));
    f.const("absent", k.b.none(k.t.option(T), SPAN));
    f.const("has", k.isSome(read()));
    f.const("other", k.coalesce(read(), k.local(value)));
    f.const("sure", k.present(read(), "assert"));
    const slot = f.var("slot", k.b.none(k.t.option(T), SPAN));
    f.do(k.set(k.local(slot), k.local(value), "coalesce"));
  };

  test("the forms for an ordinary argument", () => {
    expect(lines(at1({ arg: (k) => k.t.i32, params: items, body: forms }))).toEqual([
      "const present: i32 | undefined = coerce<some>(value)",
      "const absent: i32 | undefined = none",
      "const has: boolean = isSome items[0]",
      "const other: i32 = items[0] ?? value",
      "const sure: i32 = narrow<some,assert>(items[0])",
      "let slot: i32 | undefined = none",
      "slot ??= value",
    ]);
  });

  test("an option: the conversions between T and option(T) go", () => {
    expect(lines(at1({ arg: (k) => k.t.option(k.t.i32), params: items, body: forms }))).toEqual([
      "const present: i32 | undefined = value",
      "const absent: i32 | undefined = none",
      "const has: boolean = isSome items[0]",
      "const other: i32 | undefined = items[0] ?? value",
      "const sure: i32 | undefined = items[0]",
      "let slot: i32 | undefined = none",
      "slot ??= value",
    ]);
  });

  test("undefined itself: an option of it holds no value", () => {
    runValid(at1({ arg: (k) => k.t.unit, params: items, body: forms }));
  });

  test("never", () => {
    runValid(at1({ arg: (k) => k.t.never, params: items, body: forms }));
  });

  test("a nullable argument: `undefined` is the outer option, and `null` a value inside it", () => {
    expect(lines(at1({ arg: (k) => k.t.option(k.t.i32, "null"), params: items, body: forms }))).toEqual([
      "const present: i32 | null | undefined = coerce<some>(value)",
      "const absent: i32 | null | undefined = none",
      "const has: boolean = isSome items[0]",
      "const other: i32 | null = optChain(items[0], present: i32 | null => optChain(present, present: i32 => present)) ?? value",
      "const sure: i32 | null = narrow<some,assert>(items[0])",
      "let slot: i32 | null | undefined = none",
      "narrow<some,flow>(slot ??= coerce<some>(value))",
    ]);
  });

  /** The tests and conversions that name an absent value, for a value of type `T | null`. */
  const named = (k: Kit, f: FnKit, T: TyId, value: LocalId): void => {
    const { bool } = k.t;
    f.const("isNull", k.b.expr("unary", { op: "isNull", operand: k.local(value) }, bool, SPAN));
    f.const("isUndefined", k.b.expr("unary", { op: "isUndefined", operand: k.local(value) }, bool, SPAN));
    f.const("isSome", k.isSome(k.local(value)));
    f.const("nothing", k.b.nullLit(k.t.option(T, "null"), SPAN));
    f.const("sure", k.b.narrow("some", "assert", k.local(value), T, SPAN));
  };
  const nullable = (k: Kit, T: TyId): readonly ParamSpec[] => [["value", k.t.option(T, "null")]];

  test.each<[string, Case["arg"], readonly string[]]>([
    ["a type without an absent value", (k) => k.t.i32, [
      "const isNull: boolean = !(isSome value)",
      "const isUndefined: boolean = seq {",
      "value",
      "=> false",
      "}",
      "const isSome: boolean = isSome value",
      "const nothing: i32 | null = null",
      "const sure: i32 = narrow<some,assert>(value)",
    ]],
    ["a nullable type", (k) => k.t.option(k.t.i32, "null"), [
      "const isNull: boolean = !(isSome value)",
      "const isUndefined: boolean = seq {",
      "value",
      "=> false",
      "}",
      "const isSome: boolean = isSome value",
      "const nothing: i32 | null = null",
      "const sure: i32 | null = value",
    ]],
    ["an optional type", (k) => k.t.option(k.t.i32), [
      "const isNull: boolean = isNull value",
      "const isUndefined: boolean = isUndefined value",
      "const isSome: boolean = isSome value",
      "const nothing: i32 | null | undefined = coerce<some>(null)",
      "const sure: i32 | undefined = optChain(value, present: i32 | null => narrow<some,assert>(present))",
    ]],
    ["a type with both", (k) => k.t.option(k.t.option(k.t.i32, "null")), [
      "const isNull: boolean = isNull value",
      "const isUndefined: boolean = isUndefined value",
      "const isSome: boolean = isSome value",
      "const nothing: i32 | null | undefined = coerce<some>(null)",
      "const sure: i32 | null | undefined = value",
    ]],
    ["undefined", (k) => k.t.unit, [
      "const isNull: boolean = isNull value",
      "const isUndefined: boolean = isUndefined value",
      "const isSome: boolean = seq {",
      "value",
      "=> false",
      "}",
      "const nothing: null | undefined = coerce<some>(null)",
      "const sure: undefined = seq {",
      "value",
      "=> undefined",
      "}",
    ]],
    ["never", (k) => k.t.never, [
      "const isNull: boolean = seq {",
      "value",
      "=> true",
      "}",
      "const isUndefined: boolean = seq {",
      "value",
      "=> false",
      "}",
      "const isSome: boolean = seq {",
      "value",
      "=> false",
      "}",
      "const nothing: null = null",
      "const sure: never = narrow<never,assert>(value)",
    ]],
  ])("the tests that name an absent value: %s", (_, arg, expected) => {
    expect(lines(at1({ arg, params: nullable, body: named }))).toEqual([...expected]);
  });

  const chain = (k: Kit, f: FnKit, T: TyId, list: LocalId): void => {
    // const text = items[0]?.toString();
    const binder = f.local("item", T, "binder");
    const get = f.lambda("read", { ret: T }, (g) => g.return(k.local(binder)));
    f.const("text", k.b.optChain(k.index(k.local(list), k.i32(0)), binder, k.text(k.call(get)), SPAN));
  };

  test("an optional chain binds the present value", () => {
    const binders = (arg: Case["arg"]): TyId[] => {
      const { mono } = runValid(at1({ arg, params: items, body: chain }));
      return [...mono.program.locals].filter((local) => local.name === "item").map((local) => local.ty);
    };
    expect(binders((k) => k.t.i32).length).toBe(1);
    // The binder has the type of the value, and a local has the type `T` the rest was written for.
    expect(lines(at1({ arg: (k) => k.t.option(k.t.i32), params: items, body: chain }))).toEqual([
      "const text: string | undefined = optChain(items[0], item: i32 => seq {",
      "const item: i32 | undefined = coerce<some>(item)",
      "=> `${lambda(read)()}`",
      "})",
    ]);
  });

  test("the rest of a chain over nothing but undefined is not instantiated", () => {
    const { names } = runValid(at1({ arg: (k) => k.t.unit, params: items, body: chain }));
    expect(names.some((name) => name.includes("read"))).toBe(false);
  });
});

describe("a property of the constraint", () => {
  const named = (k: Kit): TyId => object(k.t, [field("name", k.t.str), field("size", k.t.f64), optional("note", k.t.str), field("tags", k.t.array(k.t.str))]);
  const one = (_: Kit, T: TyId): readonly ParamSpec[] => [["thing", T]];
  const member = (k: Kit, owner: LocalId, name: string, ty: TyId): HirExpr => k.b.expr("field", { object: k.local(owner), name }, ty, at(200));

  const reads = (k: Kit, f: FnKit, _: TyId, thing: LocalId): void => {
    f.const("name", member(k, thing, "name", k.t.str));
    f.const("size", member(k, thing, "size", k.t.f64));
    f.const("note", member(k, thing, "note", k.t.option(k.t.str)));
  };

  test("has the type of the argument and is converted to that of the constraint", () => {
    const arg = (k: Kit): TyId => object(k.t, [field("name", literals(k.t, "a", "b")), field("size", k.t.i32), field("more", k.t.bool), field("tags", k.t.array(k.t.str))]);
    expect(lines(at1({ arg, extends: named, params: one, body: reads }))).toEqual([
      "const name: string = coerce<enum-to-str>(thing.name)",
      "const size: f64 = coerce<int-to-float>(thing.size)",
      // The argument has no such property.
      "const note: string | undefined = seq {",
      "thing",
      "=> none",
      "}",
    ]);
  });

  test("the value itself as one of the constraint has the conversion of the argument, or none", () => {
    const bound = (k: Kit): TyId => object(k.t, [field("x", k.t.i32)]);
    const passed = (arg: (k: Kit) => TyId): string[] =>
      lines(at1({ arg, extends: bound, params: (_, T) => [["x", T]], body: (k, f, _T, x) => void f.const("y", k.b.coerce("to-constraint", k.local(x), bound(k))) }));
    expect(passed(bound)).toEqual(["const y: { x: i32 } = x"]);
    expect(passed((k) => object(k.t, [field("x", k.t.i32), field("z", k.t.str)]))).toEqual(["const y: { x: i32 } = coerce<widen-object>(x)"]);
    expect(passed((k) => k.t.never)).toEqual(["const y: { x: i32 } = coerce<from-never>(x)"]);
  });

  test("of a union is joined over its members", () => {
    const arg = (k: Kit): TyId => {
      const rest = [field("size", k.t.f64), optional("note", k.t.str)];
      return k.t.unionOf(k.t.internUnion("kind", [variant(k.t, "a", field("name", literals(k.t, "x")), ...rest), variant(k.t, "b", field("name", literals(k.t, "y")), ...rest)]));
    };
    const [name, size, note] = lines(at1({ arg, extends: named, params: one, body: reads }));
    expect([name, size, note]).toEqual(["const name: string = coerce<enum-to-str>(thing.name)", "const size: f64 = thing.size", "const note: string | undefined = thing.note"]);
  });

  test("of never is not reached", () => {
    const body: Case["body"] = (k, f, T, thing) => {
      reads(k, f, T, thing);
      f.do(k.set(member(k, thing, "size", k.t.f64), k.b.float(1, k.t.f64, SPAN), "add"));
      f.do(k.b.binary("eq", k.local(thing), k.local(thing), SPAN));
      const tags = k.t.array(k.t.str);
      f.do(k.set(k.b.indexTarget(member(k, thing, "tags", tags), k.i32(0), SPAN), k.str("t")));
      f.do(k.b.expr("intrinsic", { op: "arr.push", typeArgs: [], args: [member(k, thing, "tags", tags), k.str("t")] }, k.t.i32, SPAN));
    };
    runValid(at1({ arg: (k) => k.t.never, extends: named, params: one, body }));
  });

  test("length of a string, an array and a tuple", () => {
    const sized = (k: Kit): TyId => object(k.t, [field("length", k.t.i32)]);
    const body: Case["body"] = (k, f, _, thing) => void f.const("n", member(k, thing, "length", k.t.i32));
    const first = (arg: Case["arg"]): string | undefined => lines(at1({ arg, extends: sized, params: one, body }))[0];
    expect(first((k) => k.t.str)).toBe("const n: i32 = str.length(thing)");
    expect(first((k) => k.t.array(k.t.bool))).toBe("const n: i32 = arr.length(thing)");
    expect(first((k) => k.t.tuple([k.t.bool, k.t.str]))).toContain("const n: i32 = seq");
    expect(first(sized)).toBe("const n: i32 = thing.length");
  });

  const write: Case["body"] = (k, f, _, thing) => f.do(k.set(member(k, thing, "name", k.t.str), k.str("c")));

  test("is a place when the argument stores it at the same type", () => {
    const arg = (k: Kit): TyId => object(k.t, [field("name", k.t.str), field("size", k.t.f64), field("more", k.t.i32)]);
    expect(lines(at1({ arg, extends: named, params: one, body: write }))).toEqual(['thing.name = "c"']);
  });

  test("is no place for another type", () => {
    const arg = (k: Kit): TyId => object(k.t, [field("name", literals(k.t, "a", "b")), field("size", k.t.f64)]);
    const { diagnostics } = runRejected(at1({ arg, extends: named, params: one, body: write }), "MT7041");
    expect(diagnostics[0]?.primary).toEqual(at(200));
    expect(diagnostics[0]?.labels[0]?.span).toEqual(at(900));
  });

  test("without a conversion is rejected", () => {
    const arg = (k: Kit): TyId => object(k.t, [field("name", k.t.f64), field("size", k.t.f64)]);
    const body: Case["body"] = (k, f, _, thing) => void f.const("name", member(k, thing, "name", k.t.str));
    runRejected(at1({ arg, extends: named, params: one, body }), "MT7041");
  });

  test("selected by a key, where the argument has more properties", () => {
    const table = (k: Kit, ...more: string[]): TyId => object(k.t, ["a", "b", ...more].map((name) => field(name, k.t.i32)));
    const body: Case["body"] = (k, f, _, thing) => {
      const key = k.b.enumLit(k.t.internEnum(["a", "b"]), "a", SPAN);
      f.const("n", k.b.expr("keyedField", { object: k.local(thing), key }, k.t.i32, SPAN));
    };
    const first = (arg: Case["arg"]): string | undefined => lines(at1({ arg, extends: table, params: one, body }))[0];
    expect(first(table)).toBe('const n: i32 = thing.[enum("a")]');
    expect(first((k) => table(k, "c"))).toBe('const n: i32 = coerce<widen-object>(thing).[enum("a")]');
  });
});

/** Types of every kind, each alone, as an option and as an array of options. */
function everyArgument({ t }: Kit): TyId[] {
  const tagged = t.unionOf(t.internUnion("kind", [variant(t, "a", field("v", t.i32)), variant(t, "b")]));
  const simple = [t.i32, t.f64, t.str, t.bool, t.unit, t.never, literals(t, "a", "b"), literals(t, true), t.newtypeOf(t.internNewtype("Id", t.i32)), t.cap(t.str, 4)];
  const nested = [object(t, [field("x", t.i32)]), tagged, t.array(t.i32), t.tuple([t.i32, t.str]), t.tuple([]), t.fn([t.i32], t.unit), t.task(t.i32), t.view];
  return [...simple, ...nested].flatMap((ty) => [ty, t.option(ty), t.array(t.option(ty))]);
}

test("every argument gives a valid instance or a report", () => {
  const list = (k: Kit, op: "arr.includes" | "arr.join" | "arr.toSorted", ty: TyId, ...args: HirExpr[]): HirExpr => k.b.expr("intrinsic", { op, typeArgs: [], args }, ty, SPAN);
  everyArgument(new Kit("solid")).forEach((_, i) => {
    const sample = program((k, m) => {
      const subject = generic(k, m.id, null, "subject", { of: ["T"], sig: (T) => ({ params: items(k, T), ret: k.t.unit }) }, (T) => (f, xs, value) => {
        const read = (): HirExpr => k.index(k.local(xs), k.i32(0));
        f.do(k.b.binary("ne", k.local(value), k.local(value), SPAN));
        f.do(k.b.binary("eq", read(), k.some(k.local(value)), SPAN));
        f.do(k.text(k.local(value), read()));
        f.do(list(k, "arr.includes", k.t.bool, k.local(xs), k.local(value)));
        f.do(list(k, "arr.join", k.t.str, k.local(xs)));
        f.do(list(k, "arr.toSorted", k.t.array(T), k.local(xs)));
        const text = f.var("text", k.str(""));
        f.do(k.set(k.local(text), k.local(value), "concat"));
        f.add(k.b.throw(k.local(value), SPAN));
      });
      m.item("subject", false, subject);
      const arg = everyArgument(k)[i] ?? k.t.error;
      m.fn("main", { exported: true, params: items(k, arg) }, (f, xs, value) => f.do(k.call(k.fnRef(subject, arg), k.local(xs), k.local(value))));
    });
    expect(issues(sample)).toEqual([]);
    const result = run(sample);
    const rest = verifyHir(result.mono.program, sample.types, { allowErrors: result.diagnostics.length > 0 });
    const [, arg] = result.names;
    const other = result.codes.filter((code) => code !== "MT2040" && code !== "MT7042");
    expect({ arg, rest: rest.map((issue) => issue.message), other }).toEqual({ arg, rest: [], other: [] });
  });
});

describe("operations an argument does not have", () => {
  const point = (k: Kit): TyId => object(k.t, [field("x", k.t.i32)], "Point");
  const pair = (_: Kit, T: TyId): readonly ParamSpec[] => [["a", T], ["b", T]];
  const same: Case["body"] = (k, f, _, a, b) => f.do(k.b.binary("eq", k.local(a), k.local(b), at(300)));

  test("=== on objects, reported once with the use that gives the argument", () => {
    const { diagnostics } = runRejected(at1({ arg: point, params: pair, body: same }), "MT2040");
    expect(diagnostics[0]?.primary).toEqual(at(300));
    expect(diagnostics[0]?.message).toContain("`Point`");
    expect(diagnostics[0]?.labels).toEqual([{ span: at(900), message: "subject is used with `T = Point` here" }]);
  });

  test("=== on a string with a capacity compares the text", () => {
    expect(lines(at1({ arg: (k) => k.t.cap(k.t.str, 8), params: pair, body: same }))).toEqual(["coerce<cap-to-plain>(a) === coerce<cap-to-plain>(b)"]);
  });

  test("=== on undefined", () => {
    expect(lines(at1({ arg: (k) => k.t.unit, params: pair, body: same })).join(" ")).toContain("true");
  });

  const intrinsicCase = (op: "arr.includes" | "arr.join"): Case["body"] => (k, f, _, list, value) => {
    const args = op === "arr.join" ? [k.local(list)] : [k.local(list), k.local(value)];
    f.do(k.b.expr("intrinsic", { op, typeArgs: [], args }, op === "arr.join" ? k.t.str : k.t.bool, SPAN));
  };

  test("includes and join on objects", () => {
    runRejected(at1({ arg: point, params: items, body: intrinsicCase("arr.includes") }), "MT2040");
    runRejected(at1({ arg: point, params: items, body: intrinsicCase("arr.join") }), "MT7042");
    runValid(at1({ arg: (k) => k.t.str, params: items, body: intrinsicCase("arr.includes") }));
    runValid(at1({ arg: (k) => k.t.str, params: items, body: intrinsicCase("arr.join") }));
  });

  test("the text of an object, in a template and in a throw", () => {
    const template: Case["body"] = (k, f, _, a) => void f.const("text", k.text("a", k.local(a)));
    const raise: Case["body"] = (k, f, _, a) => f.add(k.b.throw(k.local(a), SPAN));
    for (const body of [template, raise]) {
      runRejected(at1({ arg: point, params: pair, body }), "MT7042");
      runValid(at1({ arg: (k) => k.t.never, params: pair, body }));
      runValid(at1({ arg: (k) => k.t.f64, params: pair, body }));
    }
  });
});
