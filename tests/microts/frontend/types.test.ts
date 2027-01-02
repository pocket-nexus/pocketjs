import { describe, expect, test } from "bun:test";
import ts from "typescript";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import { type DefId, idOf } from "../../../microts/compiler/support/ids.ts";
import { printTy } from "../../../microts/compiler/types/print.ts";
import { typesFixture } from "./types-fixture.ts";

const f = typesFixture(`
  declare const flag: boolean; declare const yes: true; declare const text: string;
  declare const nothing: void; declare const absent: undefined; declare const impossible: never;
  declare const ints: [i8, i16, i32, i64, u8, u16, u32, u64, usize, f32, f64];
  declare const units: [Px, Deg, Ms, Color]; declare const style: StyleClass;
  type Speed = i32; declare const speed: Speed;
  declare const name8: Cap<string, 8>; declare const rows: Cap<i32[], 4>;
  type Row<T> = Cap<T[], 16>; declare const generic: Row<f32>;

  type ItemId = i32 & { readonly __newtype?: "ItemId" };
  type UserName = string & { readonly __newtype?: "UserName" };
  type Armed = boolean & { readonly __newtype?: "Armed" };
  type Slot = ("left" | "right") & { readonly __newtype?: "Slot" };
  type Key = ItemId & { readonly __newtype?: "Key" };
  type Tagged<T> = T & { readonly __newtype?: "Tagged" };
  type Sparse = (i32 | undefined) & { readonly __newtype?: "Sparse" }; declare const sparse: Sparse;
  declare const item: ItemId; declare const user: UserName; declare const armed: Armed; declare const slot: Slot;
  declare const key: Key; declare const tagged: Tagged<i32>; declare const maybeItem: ItemId | undefined;
  declare const present: NonNullable<ItemId>;

  type Mode = "b" | "a"; type Modes = Mode | "c";
  enum Level { Low, High = 5 } const enum Dir { Up = "up", Down = "down" }
  declare const mode: Mode; declare const modes: Modes; declare const maybeMode: Mode | undefined;
  declare const nul: null; declare const orNull: Mode | null; declare const orBoth: Mode | undefined | null; declare const nothingOrNull: null | void;
  declare const inline: "z" | "y"; declare const level: Level; declare const dir: Dir; declare const up: Dir.Up;
  enum Single { One = 3 } declare const single: Single;
  declare const scale: 1 | 2 | 4; declare const auto: "auto" | 0; declare const only: "x"; type Toggle = "auto" | boolean; declare const toggle: Toggle;
  interface Point { x: i32; y: i32 } declare const keys: keyof Point;

  declare const list: i32[]; declare const frozen: readonly string[]; declare const nested: Array<i32[]>;
  declare const pair: [i32, string]; declare const triple: readonly [i32, i32, i32]; declare const empty: [];
  declare const option: string | undefined; declare const options: (i32 | undefined)[];

  declare const handler: (a: i32, b?: string) => void; declare const load: (id: i32) => Promise<string>;
  declare const started: Promise<i32>; declare const like: PromiseLike<void>; declare const rest: (...xs: i32[]) => void;
  declare const spread: (...xs: [i32, string]) => void; declare const open: (...xs: [i32, string?, ...f32[]]) => void; declare const done: () => Promise<void>;
  declare const settled: (() => Promise<i32>) | undefined;
`);

describe("scalar types", () => {
  test.each([
    ["flag", "boolean"],
    ["yes", "true"],
    ["text", "string"],
    ["nothing", "undefined"],
    ["absent", "undefined"],
    ["impossible", "never"],
    ["ints", "[i8, i16, i32, i64, u8, u16, u32, u64, usize, f32, f64]"],
    ["speed", "i32"],
    ["units", "[Px, Deg, Ms, Color]"],
    ["style", "StyleClass"],
  ])("%s", (name, printed) => {
    expect(f.show(name)).toBe(printed);
    expect(f.diagnostics()).toEqual([]);
  });

  test("units are newtypes with their base and unit", () => {
    const { types } = f;
    const defs = (name: string) =>
      types.children(f.lower(name)).concat(f.lower(name)).flatMap((id) => {
        const ty = types.get(id);
        if (ty.kind !== "newtype") return [];
        const { name: newtype, base, unit } = types.newtype(ty.def);
        return [[newtype, printTy(types, base), unit]];
      });
    expect(defs("units")).toEqual([["Px", "f32", "px"], ["Deg", "f32", "deg"], ["Ms", "f32", "ms"], ["Color", "u32", "color"]]);
    expect(defs("style")).toEqual([["StyleClass", "i32", "style"]]);
  });
});

test.each([
  ["name8", "Cap<string, 8>"],
  ["rows", "Cap<i32[], 4>"],
  ["generic", "Cap<f32[], 16>"],
])("capacity %s", (name, printed) => {
  expect(f.show(name)).toBe(printed);
});

test.each([
  ["item", "ItemId", "i32"],
  ["user", "UserName", "string"],
  ["armed", "Armed", "boolean"],
  ["slot", "Slot", `"left" | "right"`],
  ["key", "Key", "ItemId"],
  ["tagged", "Tagged", "i32"],
  ["present", "ItemId", "i32"],
  ["sparse", "Sparse", "i32"],
])("newtype %s", (name, newtype, base) => {
  const ty = f.types.get(f.lower(name));
  if (ty.kind !== "newtype") throw new Error(`${name} is ${ty.kind}`);
  const def = f.types.newtype(ty.def);
  expect([def.name, printTy(f.types, def.base), def.unit]).toEqual([newtype, base, undefined]);
  expect(f.diagnostics()).toEqual([]);
});

test("an optional newtype is an option of it", () => {
  expect(f.show("maybeItem")).toBe("ItemId | undefined");
});

describe("literal types", () => {
  const variants = (name: string) => {
    const ty = f.types.get(f.lower(name));
    if (ty.kind !== "enum") throw new Error(`${name} is ${ty.kind}`);
    const { variants, names } = f.types.enumDef(ty.def);
    return [variants, names];
  };

  test("keep the order of the source and the name of the alias", () => {
    expect(variants("modes")).toEqual([["b", "a", "c"], ["Modes"]]);
    expect(variants("mode")).toEqual([["b", "a"], ["Mode"]]);
    expect(variants("inline")).toEqual([["z", "y"], []]);
    expect(variants("keys")).toEqual([["x", "y"], []]);
  });

  test("an alias survives `| undefined`", () => {
    expect(f.show("maybeMode")).toBe("Mode | undefined");
  });

  test("`null` is a type, and an absent value beside `undefined`", () => {
    expect(["nul", "orNull", "orBoth", "nothingOrNull"].map((name) => f.show(name))).toEqual(["null", "Mode | null", "Mode | null | undefined", "null | undefined"]);
  });

  test("enums, numbers, mixed sets and one literal", () => {
    expect(variants("level")).toEqual([[0, 5], ["Level"]]);
    expect(variants("dir")).toEqual([["up", "down"], ["Dir"]]);
    expect(variants("up")).toEqual([["up"], []]);
    expect(variants("single")).toEqual([[3], ["Single"]]);
    expect(variants("scale")).toEqual([[1, 2, 4], []]);
    expect(variants("auto")).toEqual([["auto", 0], []]);
    expect(variants("only")).toEqual([["x"], []]);
    expect(variants("yes")).toEqual([[true], []]);
    expect(variants("toggle")).toEqual([["auto", false, true], ["Toggle"]]);
    expect(f.show("toggle", { expand: true })).toBe('"auto" | false | true');
    expect(f.diagnostics()).toEqual([]);
  });
});

test.each([
  ["list", "i32[]"],
  ["frozen", "string[]"],
  ["nested", "i32[][]"],
  ["pair", "[i32, string]"],
  ["triple", "[i32, i32, i32]"],
  ["empty", "[]"],
  ["option", "string | undefined"],
  ["options", "(i32 | undefined)[]"],
  ["handler", "(a: i32, b: string | undefined) => void"],
  ["load", "(a: i32) => Promise<string>"],
  ["done", "() => Promise<void>"],
  ["settled", "(() => Promise<i32>) | undefined"],
  ["started", "Task<i32>"],
  ["like", "Task<void>"],
  ["rest", "(a: i32[]) => void"],
  ["spread", "(a: i32, b: string) => void"],
  ["open", "(a: i32, b: string | undefined, c: f32[]) => void"],
])("constructed type %s", (name, printed) => {
  expect(f.show(name)).toBe(printed);
  expect(f.diagnostics()).toEqual([]);
});

test("a homogeneous tuple is a fixed array", () => {
  expect(f.types.get(f.lower("triple")).kind).toBe("fixed");
});

describe("plain number", () => {
  const source = `
    declare const direct: number; declare const inArray: number[];
    interface Size { w: number; h: f32; f(n: number): void } declare const size: Size; declare const again: Size;
    declare const copy: Partial<Size>;
    interface Box<T> { v: T; tag?: string } declare const boxed: Box<number>; declare const fine: Box<i32>;
    interface List<T> { v: T; next?: List<T> } declare const chain: List<number>;
    declare const record: Record<"a" | "b", number>;
    class Counter { count = 0 } declare const counter: Counter;
    type Id = number & { readonly __newtype?: "Id" }; declare const id1: Id; declare const id2: Id;
    declare function make(n: number): { w: number };
    const inferred = [1, 2]; const point = { x: 1 };
  `;

  test("is f64 and is reported where it is written, once", () => {
    const g = typesFixture(source);
    const report = (name: string) => [g.show(name), g.diagnostics()];
    expect(report("direct")).toEqual(["f64", ["MT1010 | number"]]);
    expect(report("direct")).toEqual(["f64", []]);
    expect(report("inArray")).toEqual(["f64[]", ["MT1010 | number[]"]]);
    expect(report("size")).toEqual(["Size", ["MT1010 | number", "MT1010 | f(n: number): void"]]);
    for (const name of ["again", "copy"]) expect(report(name)[1]).toEqual([]);
    expect(report("boxed")[1]).toEqual(["MT1010 | Box<number>"]);
    expect(report("fine")[1]).toEqual([]);
    expect(report("chain")[1]).toEqual(["MT1010 | List<number>"]);
    expect(report("record")[1]).toEqual([`MT1010 | Record<"a" | "b", number>`]);
    expect(report("counter")[1]).toEqual(["MT1010 | count = 0"]);
    expect(report("id1")).toEqual(["Id", ["MT1010 | number"]]);
    expect(report("id2")[1]).toEqual([]);
    expect(g.session.diagnostics.hasErrors).toBe(false);
  });

  test("is not reported in an inferred type, except in the properties it declares", () => {
    const g = typesFixture(source);
    const inferred = (name: string) => {
      const node = g.node(name);
      const ty = g.lowering.lower(g.checker.getTypeAtLocation(node), node, { plainNumber: "inferred" });
      return [printTy(g.types, ty, { expand: true }), g.diagnostics()];
    };
    expect(inferred("inferred")).toEqual(["f64[]", []]);
    expect(inferred("point")).toEqual(["{ x: f64 }", []]);
    expect(inferred("size")[1]).toEqual(["MT1010 | number", "MT1010 | f(n: number): void"]);
    // The same checker type, now written by the author.
    expect(g.lowering.lower(g.checker.getTypeAtLocation(g.node("inferred")), g.node("inferred"))).toBe(g.types.array(g.types.f64));
    expect(g.diagnostics()).toEqual(["MT1010 | inferred = [1, 2]"]);
  });

  test("that a library declares is not reported", () => {
    const g = typesFixture(`
      import type { AnimateOptions } from "@pocketjs/framework/animation";
      declare const delay: Pick<AnimateOptions, "delay">; interface Mine { o: Pick<AnimateOptions, "delay">; n: number } declare const mine: Mine;
    `);
    expect(g.show("delay")).toBe("{ delay?: f64 }");
    expect(g.diagnostics()).toEqual([]);
    g.lower("mine");
    expect(g.diagnostics()).toEqual(["MT1010 | number"]);
  });

  test("is an error under strict", () => {
    const g = typesFixture("declare const n: number;", { options: { strict: true } });
    g.lower("n");
    expect(g.session.diagnostics.all().map((d) => [d.severity, d.code])).toEqual([["error", "MT1010"]]);
  });
});

test("numericClass", () => {
  const g = typesFixture(`
    type Id = i32 & { readonly __newtype?: "Id" }; enum E { A, B }
    declare const a: i32; declare const px: Px; declare const id: Id; declare const color: Color; declare const style: StyleClass;
    declare const plain: number; declare const s: string; declare const e: E; declare const few: 1 | 2; declare const o: i32 | undefined;
    declare const flag: boolean; declare const other: f32; declare const cap: Cap<string, 4>; declare const two: i32 | f32;
    const literal = -5; const withLiteral = flag ? a : 0; declare const withPlain: number | i32; declare const idOrPlain: Id | number;
  `);
  const of = (name: string) => {
    const found = g.lowering.numericClass(g.checker.getTypeAtLocation(g.node(name)));
    if (found === null) return null;
    return found.kind === "branded" ? printTy(g.types, found.ty) : found.kind === "literal" ? found.value : found.kind;
  };
  const names = ["a", "px", "id", "plain", "literal", "withLiteral", "withPlain", "idOrPlain", "color", "style", "s", "e", "few", "o", "cap", "two"];
  expect(names.map(of)).toEqual(["i32", "Px", "Id", "plain", -5, "i32", "i32", "Id", null, null, null, null, null, null, null, null]);
  expect([g.show("withPlain"), g.show("idOrPlain")]).toEqual(["i32", "Id"]);
  expect(g.diagnostics()).toEqual([]);
});

test("the awaitables of the library are tasks", () => {
  const g = typesFixture(`
    import { frames, all } from "@pocketjs/framework/solid/std";
    const wait = frames(1);
    async function one(): Promise<i32> { return 1; }
    const both = all([one(), one()]);
  `);
  const inferred = (name: string) => {
    const node = g.node(name);
    return printTy(g.types, g.lowering.lower(g.checker.getTypeAtLocation(node), node, { plainNumber: "inferred" }));
  };
  expect(inferred("wait")).toBe("Task<void>");
  expect(inferred("both")).toBe("Task<[i32, i32]>");
  expect(g.diagnostics()).toEqual([]);
});

describe("signatures", () => {
  const g = typesFixture(`
    declare function plain(a: i32, b?: string, c?: f32[]): boolean;
    function defaults(a: i32, b: i32 = 2, c = 1) { return a; }
    async function load(key: i32): Promise<string> { return ""; }
    function numbers(n: number): number { return n; }
    function id<T>(value: T, others: T[]): T | undefined { return value; }
    const made = id<number>(1, []);
    type Job = Promise<{ x: i32 }>; declare function job(): Job; declare function pick(...rest: [i32, ...string[]]): void;
    declare function later(): Promise<"z" | "y">;
    function local<T>(seed: T) { interface Node { v: T; next?: Node } const chain: Node = { v: seed }; return chain; }
  `);
  const signature = (name: string): ts.Signature => {
    const node = g.node(name);
    const found = ts.isFunctionDeclaration(node) ? g.checker.getSignatureFromDeclaration(node) : undefined;
    if (found === undefined) throw new Error(`${name} is not a function`);
    return found;
  };
  const show = (found: ts.Signature, name: string) => {
    const { params, ret, async } = g.lowering.lowerSignature(found, g.node(name));
    return [params.map((param) => printTy(g.types, param)), printTy(g.types, ret), async];
  };

  test("optional parameters, defaults and async", () => {
    expect(show(signature("plain"), "plain")).toEqual([["i32", "string | undefined", "f32[] | undefined"], "boolean", false]);
    expect(show(signature("defaults"), "defaults")).toEqual([["i32", "i32 | undefined", "f64 | undefined"], "i32", false]);
    expect(show(signature("load"), "load")).toEqual([["i32"], "string", true]);
    expect(g.diagnostics()).toEqual([]);
  });

  test("the awaited type is not the type of the annotation", () => {
    const ret = (name: string) => g.lowering.lowerSignature(signature(name), g.node(name)).ret;
    expect(printTy(g.types, ret("job"))).toBe("{ x: i32 }");
    const later = g.types.get(ret("later"));
    expect(later.kind === "enum" ? g.types.enumDef(later.def).variants : later.kind).toEqual(["z", "y"]);
  });

  test("a rest tuple is a list of parameters", () => {
    expect(show(signature("pick"), "pick")).toEqual([["i32", "string[]"], "undefined", false]);
    expect(g.diagnostics()).toEqual([]);
  });

  test("a plain number is reported at the annotation", () => {
    show(signature("numbers"), "numbers");
    expect(g.diagnostics()).toEqual(["MT1010 | number", "MT1010 | number"]);
  });

  test("an instance of a generic signature does not report its annotations", () => {
    const node = g.node("made");
    const call = ts.isVariableDeclaration(node) ? node.initializer : undefined;
    const resolved = call !== undefined && ts.isCallExpression(call) ? g.checker.getResolvedSignature(call) : undefined;
    if (resolved === undefined) throw new Error("no signature");
    expect(show(resolved, "made")).toEqual([["f64", "f64[]"], "f64 | undefined", false]);
    expect(g.diagnostics()).toEqual([]);
  });

  test("type parameters lower to their definition inside a scope only", () => {
    const parameter = (name: string): ts.Symbol => {
      const node = g.node(name);
      const [first] = ts.isFunctionDeclaration(node) ? (node.typeParameters ?? []) : [];
      const symbol = first === undefined ? undefined : g.checker.getSymbolAtLocation(first.name);
      if (symbol === undefined) throw new Error(`${name} is not generic`);
      return symbol;
    };
    const T = idOf<DefId>(7);
    const scoped = (def: DefId) =>
      g.lowering.withTypeParams(new Map([[parameter("id"), def]]), () => show(signature("id"), "id"));
    expect(scoped(T)).toEqual([["T7", "T7[]"], "T7 | undefined", false]);
    expect(show(signature("id"), "id")).toEqual([["<error>", "<error>[]"], "<error>", false]);
    expect(g.diagnostics().map((text) => text.split(" | ")[0])).toEqual(["MT2005", "MT2005", "MT2005"]);
    // No type of the closed scope is left in the cache.
    expect(scoped(idOf<DefId>(8))).toEqual([["T8", "T8[]"], "T8 | undefined", false]);

    // `within` replaces what is in scope, and a scope keeps its definition between two uses.
    const inner = g.lowering.openScope(new Map([[parameter("id"), idOf<DefId>(9)]]), null);
    const nested = g.lowering.withTypeParams(new Map([[parameter("id"), T]]), () =>
      g.lowering.within(inner, () => show(signature("id"), "id")),
    );
    expect(nested).toEqual([["T9", "T9[]"], "T9 | undefined", false]);
    expect(g.diagnostics()).toEqual([]);

    // A recursive declaration inside a generic function has the parameter in its identity.
    const node = g.lowering.withTypeParams(new Map([[parameter("local"), T]]), () => g.lower("chain"));
    expect(printTy(g.types, node)).toBe("Node<T7>");
    const instance = g.types.substitute(node, new Map([[T, g.types.i32]]));
    expect(printTy(g.types, instance, { expand: true })).toBe("{ v: i32; next?: Node<i32> }");
  });

  test("one parameter cannot have two definitions at a time", () => {
    const symbol = g.checker.getSymbolAtLocation(g.node("T").name ?? g.file);
    if (symbol === undefined) throw new Error("no symbol");
    const nested = () =>
      g.lowering.withTypeParams(new Map([[symbol, idOf<DefId>(1)]]), () =>
        g.lowering.withTypeParams(new Map([[symbol, idOf<DefId>(2)]]), () => 0),
      );
    expect(nested).toThrow(CompilerBug);
  });
});
