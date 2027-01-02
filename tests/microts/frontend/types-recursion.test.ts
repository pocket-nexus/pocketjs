import { describe, expect, test } from "bun:test";
import { MAX_INSTANCES, MAX_NESTING } from "../../../microts/compiler/frontend/ts/types.ts";
import { type DefId, idOf } from "../../../microts/compiler/support/ids.ts";
import { printTy } from "../../../microts/compiler/types/print.ts";
import { type TypesFixture, typesFixture } from "./types-fixture.ts";

const EXPAND = { expand: true } as const;
const SOURCE = `
  interface Tree { value: i32; kids: Tree[] } declare const tree: Tree;
  type Link = { value: i32; next?: Link }; declare const link: Link;
  interface A { b?: B } interface B { a: A[]; n: i32 } declare const a: A; declare const b: B;
  interface User { tree: Tree; n: i32 } declare const user: User;

  interface List<T> { value: T; next?: List<T> } declare const listI: List<i32>; declare const listS: List<string>;
  interface Box<T> { value: T } interface Q { box?: Box<Q> } declare const q: Q; declare const boxQ: Box<Q>; declare const boxI: Box<i32>;
  interface Forest { trees: List<Forest> } declare const forest: Forest;

  type Expr = { kind: "num"; value: i32 } | { kind: "add"; left: Expr; right: Expr }; declare const expr: Expr;
  type Rose<T> = { kind: "leaf"; value: T } | { kind: "node"; kids: Rose<T>[] };
  declare const roseI: Rose<i32>; declare const roseS: Rose<string>;
  interface Num { kind: "num" } interface Neg { kind: "neg"; of: Term } type Term = Num | Neg; declare const term: Term; declare const neg: Neg;

  interface View { onPress: (self: View) => void; pos: [i32, View | undefined] } declare const view: View;
  type Handler = (event: Ev) => void; interface Ev { again: Handler } declare const handler: Handler; declare const ev: Ev;
  class Item { parent: Item | undefined; go(): void {} } declare const item: Item;
  interface Options { name: string; nested: Partial<Options>[] } declare const options: Options; declare const part: Partial<Options>;
  interface Holder { m: Flags<{ on: boolean }> } type Flags<T> = { [K in keyof T]: Holder | undefined };
  declare const holder: Holder; declare const flags: Flags<{ on: boolean }>;
  interface Ghost<T> { self?: Ghost<T> } interface Haunted { ghost: Ghost<Haunted> } declare const haunted: Haunted;
  interface Twin { value: i32; kids: Twin[] } declare const twin: Twin;
`;

const isNominal = (f: TypesFixture, name: string): boolean => f.types.shape(f.shape(f.lower(name))).decl !== undefined;

describe("recursive declarations", () => {
  const f = typesFixture(SOURCE);

  test.each([
    ["tree", "{ value: i32; kids: Tree[] }"],
    ["link", "{ value: i32; next?: Link }"],
    ["a", "{ b?: B }"],
    ["b", "{ a: A[]; n: i32 }"],
    ["listI", "{ value: i32; next?: List<i32> }"],
    ["listS", "{ value: string; next?: List<string> }"],
    ["forest", "{ trees: List<Forest> }"],
    ["neg", `{ kind: "neg"; of: Term }`],
    ["view", "{ onPress: (a: View) => void; pos: [i32, View | undefined] }"],
    ["ev", "{ again: (a: Ev) => void }"],
    ["item", "{ parent: Item | undefined }"],
    ["part", "{ name?: string; nested?: Partial<Options>[] }"],
    ["options", "{ name: string; nested: Partial<Options>[] }"],
    ["haunted", "{ ghost: Ghost<Haunted> }"],
  ])("%s is nominal", (name, printed) => {
    f.lower("term"); // names the union inside Neg
    expect(f.show(name, EXPAND)).toBe(printed);
    expect(isNominal(f, name)).toBe(true);
    expect(f.diagnostics()).toEqual([]);
  });

  test("a type that only mentions a recursive one is structural", () => {
    for (const name of ["user", "boxI", "boxQ"]) expect([name, isNominal(f, name)]).toEqual([name, false]);
    expect(f.show("boxQ", EXPAND)).toBe("{ value: Q }");
    expect(isNominal(f, "q")).toBe(true);
  });

  test("two recursive declarations with one structure are two types", () => {
    expect(f.lower("twin")).not.toBe(f.lower("tree"));
  });

  test("a union alias is recursive through its members", () => {
    expect(f.show("expr", EXPAND)).toBe(`{ kind: "num"; value: i32 } | Expr.add`);
    const ty = f.types.get(f.lower("expr"));
    const add = ty.kind === "union" ? f.types.unionDef(ty.def).variants[1] : undefined;
    if (add === undefined) throw new Error("no second variant");
    expect(f.types.shape(add.shape).fields.map((field) => [field.name, field.ty])).toEqual([
      ["kind", f.types.enumOf(f.types.internEnum(["add"]))],
      ["left", f.lower("expr")],
      ["right", f.lower("expr")],
    ]);
    expect(f.show("roseI")).toBe(`{ kind: "leaf"; value: i32 } | Rose.node<i32>`);
    expect(f.lower("roseS")).not.toBe(f.lower("roseI"));
  });

  test("a mapped type is recursive per instance", () => {
    expect(f.show("holder", EXPAND)).not.toContain("<error>");
    expect(f.show("flags", EXPAND)).toBe("{ on: Holder | undefined }");
    expect(f.diagnostics()).toEqual([]);
  });

  test("an instance equals the substituted generic declaration", () => {
    const scoped = (name: string) => {
      const symbol = f.checker.getSymbolAtLocation(f.node(name).name ?? f.file);
      const parameter = f.node("T"); // List<T>
      const T = f.checker.getSymbolAtLocation(parameter.name ?? f.file);
      if (symbol === undefined || T === undefined) throw new Error("no symbol");
      return f.lowering.withTypeParams(new Map([[T, idOf<DefId>(3)]]), () => f.lowering.lowerDeclaredTypeOf(symbol));
    };
    const generic = scoped("List");
    expect(printTy(f.types, generic)).toBe("List<T3>");
    expect(f.types.substitute(generic, new Map([[idOf<DefId>(3), f.types.i32]]))).toBe(f.lower("listI"));
  });
});

test("the shapes do not depend on the type lowering starts from", () => {
  const names = ["tree", "link", "a", "b", "user", "listI", "q", "boxQ", "forest", "expr", "roseI", "term", "neg"];
  names.push("view", "handler", "ev", "item", "options", "part", "holder", "flags", "haunted");
  const shown = (order: readonly string[]) => {
    const f = typesFixture(SOURCE);
    for (const name of order) f.lower(name);
    expect(f.diagnostics()).toEqual([]);
    return names.map((name) => [name, f.show(name, EXPAND), f.types.get(f.lower(name)).kind === "object" && isNominal(f, name)]);
  };
  expect(shown([...names].reverse())).toEqual(shown(names));
});

describe("rejected recursion", () => {
  const f = typesFixture(`
    type Nodes = { next?: Nodes }[]; declare const nodes: Nodes;
    type Deep = Deep[]; declare const deep: Deep;
    type Self = () => Self; declare const self: Self;
    interface Grow<T> { value: T; next?: Grow<T[]>; other?: Grow<[T, T]> } declare const grow: Grow<i32>; declare const inside: { g: Grow<i32> };
    type Fns<T> = () => Fns<T[]>; declare const fns: Fns<i32>;
  `);

  test("through anonymous types", () => {
    f.lower("nodes");
    expect(f.diagnostics()).toEqual(["MT1035 | Nodes | next?: Nodes"]);
    f.lower("deep");
    expect(f.diagnostics()).toEqual(["MT1035 | Deep"]);
    f.lower("self");
    expect(f.diagnostics()).toEqual(["MT1035 | Self"]);
  });

  test("through ever larger instances", () => {
    f.lower("grow");
    expect(f.diagnostics().map((text) => text.slice(0, 18))).toEqual(["MT1042 | Grow<i32>"]);
    f.lower("fns");
    expect(f.diagnostics()).toEqual(["MT1042 | Fns<i32>"]);
  });
});

describe("the bounds of the lowering", () => {
  const rejected = (source: string): readonly string[] => {
    const f = typesFixture(source);
    f.lower("value");
    return f.diagnostics().map((text) => text.slice(0, 6));
  };

  test("arrays nest up to the bound", () => {
    const nested = (depth: number): string => `declare const value: i32${"[]".repeat(depth)};`;
    expect(rejected(nested(MAX_NESTING - 1))).toEqual([]);
    expect(rejected(nested(MAX_NESTING))).toEqual(["MT1042"]);
  });

  test("a chain of instances that ends is not counted", () => {
    const length = MAX_INSTANCES + 10;
    expect(
      rejected(`
        interface Count<D extends readonly i32[]> { size: D["length"]; next: D extends [i32, ...infer Rest extends i32[]] ? Count<Rest> : null }
        declare const value: Count<[${Array.from({ length }, () => "i32").join(", ")}]>;`),
    ).toEqual([]);
  });
});
