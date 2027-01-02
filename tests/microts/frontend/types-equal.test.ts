// Types that TypeScript keeps apart and that are one type to the program.
import { describe, expect, test } from "bun:test";
import ts from "typescript";
import { type DefId, idOf } from "../../../microts/compiler/support/ids.ts";
import { printTy } from "../../../microts/compiler/types/print.ts";
import { type FixtureOptions, type TypesFixture, typesFixture } from "./types-fixture.ts";

/** The type of a variable, from its annotation or from its initialiser. */
function inferred(f: TypesFixture, name: string) {
  const node = f.node(name);
  return f.lowering.lower(f.checker.getTypeAtLocation(node), node, { plainNumber: "inferred" });
}

/** Every permutation that starts at another name: each name is lowered first once. */
function rotations(names: readonly string[]): readonly (readonly string[])[] {
  return names.map((_, start) => [...names.slice(start), ...names.slice(0, start)]);
}

/** Lowers the names of every group in several orders. A group is one type; two groups are two types. */
function expectGroups(source: string, groups: readonly (readonly string[])[], options?: FixtureOptions): void {
  const program = typesFixture(source, options);
  for (const order of rotations(groups.flat())) {
    const f = program.unlowered();
    for (const name of order) inferred(f, name);
    const ids = groups.map((group) => [...new Set(group.map((name) => inferred(f, name)))]);
    expect([order[0], ids.map((group) => group.length)]).toEqual([order[0], groups.map(() => 1)]);
    expect(new Set(ids.flat()).size).toBe(groups.length);
    expect(f.diagnostics()).toEqual([]);
  }
}

describe("an alias of an instance of a recursive alias", () => {
  test("is that instance", () => {
    expectGroups(
      `
      type Node2<T> = { v: T; next?: Node2<T> }; type IntList = Node2<i32>; type Lists = IntList;
      declare const direct: Node2<i32>; declare const named: IntList; declare const twice: Lists; const next = named.next!;
      declare const text: Node2<string>;
      type Swapped<A, B = A> = Two<B, A>; type Two<A, B> = { a: A; b: B; t?: Swapped<B, A> };
      declare const two: Two<i32, string>; declare const swapped: Swapped<string, i32>; const inner = two.t!;
      type Options = { name: string; nested: Partial<Options>[] }; type Some = Partial<Options>;
      declare const partial: Partial<Options>; declare const some: Some;
    `,
      [["direct", "named", "twice", "next"], ["text"], ["two", "swapped", "inner"], ["partial", "some"]],
    );
  });

  test("through a union", () => {
    expectGroups(
      `
      type Rose<T> = { kind: "leaf"; v: T } | { kind: "node"; kids: Renamed<T>[] }; type Renamed<T> = Rose<T>; type IntRose = Rose<i32>;
      declare const rose: Rose<i32>; declare const renamed: Renamed<i32>; declare const int: IntRose; declare const text: Rose<string>;
    `,
      [["rose", "renamed", "int"], ["text"]],
    );
  });

  test("equals the substituted generic alias", () => {
    const f = typesFixture(`
      type Chain<T> = { v: T; next?: Link<T> }; type Link<T> = Chain<T>; declare const chain: Chain<i32>;
      function generic<T>() { let inner: Link<T>; }
    `);
    const generic = f.node("generic");
    const [parameter] = ts.isFunctionDeclaration(generic) ? (generic.typeParameters ?? []) : [];
    const T = parameter === undefined ? undefined : f.checker.getSymbolAtLocation(parameter.name);
    if (T === undefined) throw new Error("no type parameter");
    const def = idOf<DefId>(4);
    const inner = f.lowering.withTypeParams(new Map([[T, def]]), () => f.lower("inner"));
    expect(f.types.substitute(inner, new Map([[def, f.types.i32]]))).toBe(f.lower("chain"));
  });
});

test("two spellings of an instance on a cycle through a recursive declaration", () => {
  expectGroups(
    `
    interface Holder { m: Flags<{ on: boolean }> } type Flags<T> = { [K in keyof T]: Holder | undefined };
    declare const holder: Holder; const field = holder.m; declare const other: Flags<{ on: boolean }>;
  `,
    [["field", "other"], ["holder"]],
  );
});

describe("a mapped type that changes nothing", () => {
  const SOURCE = `
    import { ref, shallowRef } from "vue";
    interface Tree { v: i32; kids: Tree[]; at?: [Px, Tree | undefined] } declare const tree: Tree;
    type Json = { kind: "text"; v: string } | { kind: "list"; v: Json[] }; declare const json: Json;
    declare const rows: Cap<i32[], 4>;
  `;

  test("is its source: the values of Vue refs", () => {
    expectGroups(
      `${SOURCE}
      const t = ref<Tree>(tree); const treeValue = t.value; const kid = t.value.kids[0]!;
      const j = ref<Json>(json); const jsonValue = j.value; const r = ref<Cap<i32[], 4>>([]); const rowsValue = r.value;
    `,
      [["tree", "treeValue", "kid"], ["json", "jsonValue"], ["rows", "rowsValue"], ["t"], ["j"], ["r"]],
      { framework: "vue" },
    );
  });

  test("over a branded scalar is the scalar, as it is over a primitive", () => {
    const f = typesFixture(`
      type Frozen<T> = { readonly [K in keyof T]: T[K] extends object ? Frozen<T[K]> : T[K] };
      interface Player { id: i32; at: { x: Px }; name: Cap<string, 8> } declare const frozen: Frozen<Player>;
    `);
    expect(f.show("frozen", { expand: true })).toBe("{ readonly id: i32; readonly at: { readonly x: Px }; readonly name: Cap<string, 8> }");
    expect(f.diagnostics()).toEqual([]);
  });

  test("with one difference is another type", () => {
    const f = typesFixture(`
      interface Point { x: i32; y?: f32 } declare const point: Point;
      declare const frozen: Readonly<Point>; declare const partial: Partial<Point>; declare const required: Required<Point>;
      declare const floats: { [K in keyof Point]: f32 }; declare const same: { [K in keyof Point]: Point[K] };
      declare const wide: { [K in keyof Cap<i32[], 4>]: string };
    `);
    const point = f.lower("point");
    for (const name of ["frozen", "partial", "required", "floats"]) expect([name, f.lower(name) === point]).toEqual([name, false]);
    expect(f.show("floats", { expand: true })).toBe("{ x: f32; y?: f32 }");
    expect(f.lower("same")).toBe(point);
    expect(f.diagnostics()).toEqual([]);
    expect(f.lower("wide")).toBe(f.types.error);
    expect(f.diagnostics().map((text) => text.slice(0, 6))).toEqual(["MT1030"]);
  });

  test("keeps a union of objects a union", () => {
    const f = typesFixture(`${SOURCE} const j = ref<Json>(json);`, { framework: "vue" });
    const cell = f.types.get(inferred(f, "j"));
    expect(cell.kind === "cell" ? f.types.get(cell.inner).kind : cell.kind).toBe("union");
  });
});

describe("a branded scalar in a union with unbranded values", () => {
  const f = typesFixture(`
    import { mergeProps } from "solid-js";
    type User = string & { readonly __newtype?: "User" }; type Armed = boolean & { readonly __newtype?: "Armed" };
    type Side = ("left" | "right") & { readonly __newtype?: "Side" };
    declare const flag: boolean; declare const user: User; declare const armed: Armed; declare const style: StyleClass;
    declare const color: Color; declare const title: Cap<string, 8>; declare const maybe: User | undefined;
    const anyStyle = flag ? style : ""; const anyColor = flag ? color : "#fff"; const anyUser = maybe ?? "nobody";
    const anyTitle = flag ? title : "x"; const anyArmed = flag ? armed : true; declare const anySide: Side | "left";
    declare const props: { cls?: StyleClass; name?: User }; const merged = mergeProps({ cls: "p-2", name: "" }, props);
    const mergedStyle = merged.cls; const mergedName = merged.name;
    declare const users: User | i32; declare const mixed: User | "a" | 1; declare const two: User | StyleClass;
  `);

  test.each([
    ["anyStyle", "StyleClass"],
    ["anyColor", "Color"],
    ["anyUser", "User"],
    ["anyTitle", "Cap<string, 8>"],
    ["anyArmed", "Armed"],
    ["anySide", "Side"],
    ["mergedStyle", "StyleClass"],
    ["mergedName", "User"],
  ])("%s", (name, printed) => {
    expect(printTy(f.types, inferred(f, name))).toBe(printed);
    expect(f.diagnostics()).toEqual([]);
  });

  test.each(["users", "mixed", "two"])("%s is rejected", (name) => {
    expect(f.lower(name)).toBe(f.types.error);
    expect(f.diagnostics().map((text) => text.slice(0, 6))).toEqual(["MT1032"]);
  });
});
