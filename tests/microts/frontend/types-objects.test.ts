import { describe, expect, test } from "bun:test";
import { typesFixture } from "./types-fixture.ts";

const EXPAND = { expand: true } as const;

describe("object types", () => {
  const f = typesFixture(`
    interface Point { x: i32; readonly y: f32; label?: string }
    type Alias = { label?: string; readonly y: f32; x: i32 };
    interface Named extends Point { name: string }
    declare const point: Point; declare const alias: Alias; declare const named: Named;
    declare const anonymous: { b: i32; a?: i32 | undefined }; declare const none: {};
    declare const actions: { run(n: i32): void; stop?: () => void; readonly get: () => Promise<i32> };

    declare const partial: Partial<Point>; declare const required: Required<Point>; declare const frozen: Readonly<Point>;
    declare const pick: Pick<Point, "y" | "label">; declare const omit: Omit<Point, "label">;
    declare const record: Record<"b" | "a", i32>;
    type Mutable<T> = { -readonly [K in keyof T]: T[K] }; declare const mutable: Mutable<Point>;
    type Getters<T> = { readonly [K in keyof T & string as \`get_\${K}\`]: () => T[K] }; declare const getters: Getters<{ n: i32 }>;
    type Half = Partial<Point>; declare const half: Half;
    type Exclusive = { a: i32; b?: never }; declare const exclusive: Exclusive;

    declare const both: Point & { z: i32 }; type Merged = { a: i32 } & { b: string } & { a: i32 }; declare const merged: Merged;
    declare const trimmed: NonNullable<Point | undefined>;

    interface Box<T> { value: T; list: T[] } type Pair<A, B = A> = { first: A; second: B };
    declare const boxI: Box<i32>; declare const boxS: Box<string>; declare const boxBox: Box<Box<i32>>;
    declare const pairI: Pair<i32>; declare const pairM: Pair<i32, Point>;
    declare const width: Point["x"]; declare const elem: Point[][number];
    type IsText<T> = T extends string ? { text: T } : { count: i32 }; declare const conditional: IsText<i32>;

    class Counter {
      count: i32 = 0; readonly step: i32; #hidden: string = ""; static total: i32 = 0; onChange?: (n: i32) => void;
      constructor(step: i32, private readonly unit: string, plain: i32) { this.step = step; }
      bump(): void { const self = this; } get twice(): i32 { return this.count; }
    }
    class Holder<T> { item: T; constructor(item: T) { this.item = item; } take(): T { return this.item; } }
    declare const counter: Counter; declare const holder: Holder<Counter>;
    declare const counterPart: Pick<Counter, "count" | "bump">;
  `);

  test.each([
    ["point", "{ x: i32; readonly y: f32; label?: string }"],
    ["named", "{ name: string; x: i32; readonly y: f32; label?: string }"],
    ["anonymous", "{ b: i32; a?: i32 }"],
    ["none", "{}"],
    ["actions", "{ run: (a: i32) => void; stop?: () => void; readonly get: () => Promise<i32> }"],
    ["partial", "{ x?: i32; readonly y?: f32; label?: string }"],
    ["required", "{ x: i32; readonly y: f32; label: string }"],
    ["frozen", "{ readonly x: i32; readonly y: f32; readonly label?: string }"],
    ["pick", "{ readonly y: f32; label?: string }"],
    ["omit", "{ x: i32; readonly y: f32 }"],
    ["record", "{ b: i32; a: i32 }"],
    ["mutable", "{ x: i32; y: f32; label?: string }"],
    ["getters", "{ readonly get_n: () => i32 }"],
    ["exclusive", "{ a: i32; b?: undefined }"],
    ["both", "{ x: i32; readonly y: f32; label?: string; z: i32 }"],
    ["merged", "{ a: i32; b: string }"],
    ["boxI", "{ value: i32; list: i32[] }"],
    ["boxS", "{ value: string; list: string[] }"],
    ["boxBox", "{ value: { value: i32; list: i32[] }; list: { value: i32; list: i32[] }[] }"],
    ["pairI", "{ first: i32; second: i32 }"],
    ["pairM", "{ first: i32; second: Point }"],
    ["conditional", "{ count: i32 }"],
    ["counter", `{ count: i32; readonly step: i32; "#hidden": string; onChange?: (a: i32) => void; readonly unit: string }`],
    ["holder", "{ item: Counter }"],
    ["counterPart", "{ count: i32; bump: () => void }"],
  ])("%s", (name, printed) => {
    f.lower("point");
    f.lower("counter");
    const shown = f.show(name, EXPAND);
    expect(shown.split(/[;{}]/).map((part) => part.trim()).sort()).toEqual(printed.split(/[;{}]/).map((part) => part.trim()).sort());
    expect(f.diagnostics()).toEqual([]);
  });

  test("fields keep the order of the declaration", () => {
    expect(f.show("point", EXPAND)).toBe("{ x: i32; readonly y: f32; label?: string }");
    expect(f.types.shape(f.shape(f.lower("anonymous"))).declOrder).toEqual(["b", "a"]);
  });

  test("equal structure is one shape with every name", () => {
    const point = f.lower("point");
    expect(f.lower("alias")).toBe(point);
    expect(f.types.shapeNames(f.shape(point))).toEqual(["Point", "Alias"]);
    expect(f.types.shape(f.shape(point)).recursive).toBe(false);
    expect(f.types.shape(f.shape(point)).origin).toHaveLength(2);
    expect(f.lower("trimmed")).toBe(point);
    expect(f.lower("elem")).toBe(point);
    expect(f.lower("half")).toBe(f.lower("partial"));
    expect(f.types.shapeNames(f.shape(f.lower("half")))).toEqual(["Half"]);
  });

  test("an instance of a generic type does not take its name", () => {
    expect(f.types.shapeNames(f.shape(f.lower("boxI")))).toEqual([]);
    expect(f.types.shapeNames(f.shape(f.lower("pairM")))).toEqual([]);
  });

  test("an indexed access is the type of the property", () => {
    expect(f.show("width")).toBe("i32");
  });

  test("`this` in a class is the class", () => {
    const self = f.node("self");
    expect(f.lowering.lower(f.checker.getTypeAtLocation(self), self)).toBe(f.lower("counter"));
  });

  test("declared types", () => {
    for (const [declaration, value] of [["Point", "point"], ["Merged", "merged"], ["Counter", "counter"]] as const) {
      const symbol = f.checker.getSymbolAtLocation(f.node(declaration).name ?? f.file);
      if (symbol === undefined) throw new Error("no symbol");
      expect(f.lowering.lowerDeclaredTypeOf(symbol)).toBe(f.lower(value));
    }
  });
});

describe("unions of object types", () => {
  const f = typesFixture(`
    interface Circle { kind: "circle"; r: i32 } interface Rect { kind: "rect"; w: i32; h: i32 }
    type Shape = Rect | Circle; declare const shape: Shape; declare const maybe: Shape | undefined; declare const circle: Circle;
    declare const inline: { t: "a"; n: i32 } | { t: "b" };
    type Result<T> = { ok: "yes"; value: T } | { ok: "no"; error: string };
    declare const result: Result<i32>; declare const other: Result<Shape>;
    type Wide = { version: "1"; kind: "x" } | { version: "1"; kind: "y" }; declare const wide: Wide;
    enum K { A = "a", B = "b" } declare const byEnum: { k: K.A; n: i32 } | { k: K.B };
    type Based = { id: i32 } & ({ kind: "p" } | { kind: "q"; n: i32 }); declare const based: Based;
    interface P { x: i32 } interface Q { x: i32 } declare const same: P | Q;
    type Outcome<T, E> = { ok: true; value: T } | { ok: false; error: E }; declare const outcome: Outcome<i32, string>;
    declare const digits: { kind: 1; n: i32 } | { kind: 0 }; enum Op { Push, Pop = 4 } declare const byOp: { op: Op.Pop } | { op: Op.Push; n: i32 };
    declare const mixed: { k: "1"; a: i32 } | { k: 1 } | { k: true; b: i32 } | { k: "true" };
    interface Front { a: "1"; b: "x" } interface Back { b: "y"; n: i32; a: "2" } type FB = Front | Back; type BF = Back | Front;
    declare const fb: FB; declare const bf: BF;
  `);
  const union = (name: string) => {
    const ty = f.types.get(f.lower(name));
    if (ty.kind !== "union") throw new Error(`${name} is ${ty.kind}`);
    const { discriminant, variants, names } = f.types.unionDef(ty.def);
    return [discriminant, variants.map((variant) => variant.tag), names];
  };

  test("variants follow the source, by the first distinguishing property", () => {
    expect(union("shape")).toEqual(["kind", ["rect", "circle"], ["Shape"]]);
    expect(union("inline")).toEqual(["t", ["a", "b"], []]);
    expect(union("result")).toEqual(["ok", ["yes", "no"], []]);
    expect(union("wide")).toEqual(["kind", ["x", "y"], ["Wide"]]);
    expect(union("byEnum")).toEqual(["k", ["a", "b"], []]);
    expect(union("based")).toEqual(["kind", ["p", "q"], ["Based"]]);
    expect(f.diagnostics()).toEqual([]);
  });

  test("tags are booleans, numbers, members of numeric enums, and a mix of kinds", () => {
    expect(union("outcome")).toEqual(["ok", [true, false], []]);
    expect(union("digits")).toEqual(["kind", [1, 0], []]);
    expect(union("byOp")).toEqual(["op", [4, 0], []]);
    expect(union("mixed")).toEqual(["k", ["1", 1, true, "true"], []]);
    expect(f.show("outcome")).toBe("{ ok: true; value: i32 } | { ok: false; error: string }");
    expect(f.show("mixed")).toBe('{ k: "1"; a: i32 } | { k: 1 } | { k: true; b: i32 } | { k: "true" }');
    expect(f.diagnostics()).toEqual([]);
  });

  test("the discriminant of a member is a literal type", () => {
    const ty = f.types.get(f.lower("outcome"));
    const [first] = ty.kind === "union" ? f.types.unionDef(ty.def).variants : [];
    if (first === undefined) throw new Error("no union");
    expect(f.types.fieldOf(first.shape, "ok")?.ty).toBe(f.types.enumOf(f.types.internEnum([true])));
  });

  test("the discriminant does not depend on the order of the members", () => {
    expect(f.lower("bf")).toBe(f.lower("fb"));
  });

  test("a member has one shape inside and outside the union", () => {
    const ty = f.types.get(f.lower("shape"));
    if (ty.kind !== "union") throw new Error("no union");
    expect(f.types.unionDef(ty.def).variants.map((variant) => f.types.object(variant.shape))).toContain(f.lower("circle"));
  });

  test("an optional union and instances of a generic one", () => {
    expect(f.show("maybe")).toBe("Shape | undefined");
    expect(f.show("other")).toBe(`{ ok: "yes"; value: Shape } | { ok: "no"; error: string }`);
  });

  test("members with one structure are that type", () => {
    expect(f.show("same")).toBe("P");
  });
});

describe("frameworks", () => {
  test("Solid", () => {
    const f = typesFixture(`
      import type { Accessor, Context, JSX, Setter, Signal } from "solid-js";
      import type { NodeSlot } from "@pocketjs/framework/animation";
      declare const get: Accessor<i32>; declare const set: Setter<i32>; declare const signal: Signal<string>;
      type SetList<T> = Setter<T[]>; declare const setList: SetList<i32>;
      declare const context: Context<i32 | undefined>; declare const element: JSX.Element; declare const maybe: JSX.Element | undefined;
      declare const props: { children?: JSX.Element; render: (n: Accessor<i32>) => JSX.Element }; declare const slot: NodeSlot;
    `);
    const { types } = f;
    expect(f.show("get")).toBe("() => i32");
    expect(f.lower("set")).toBe(types.cell(types.i32, "write", "solid-signal"));
    expect(f.lower("setList")).toBe(types.cell(types.array(types.i32), "write", "solid-signal"));
    expect(f.show("signal")).toBe("[() => string, Setter<string>]");
    expect(f.lower("context")).toBe(types.cell(types.option(types.i32), "read", "context"));
    for (const name of ["element", "maybe"]) expect(f.lower(name)).toBe(types.view);
    expect(f.show("props")).toBe("{ children?: JSX.Element; render: (a: () => i32) => JSX.Element }");
    expect(f.lower("slot")).toBe(types.noderef);
    expect(f.diagnostics()).toEqual([]);
  });

  test("Vue", () => {
    const f = typesFixture(
      `
      import type { ComputedRef, InjectionKey, ModelRef, Ref, ShallowRef, WritableComputedRef } from "vue";
      import { computed, ref } from "vue";
      declare const r: Ref<i32>; declare const s: ShallowRef<string[]>; declare const c: ComputedRef<i32 | undefined>;
      declare const w: WritableComputedRef<i32>; declare const m: ModelRef<string>; declare const key: InjectionKey<i32>;
      const count = ref<i32>(0); const twice = computed(() => count.value);
    `,
      { framework: "vue" },
    );
    const { types } = f;
    expect(f.lower("r")).toBe(types.cell(types.i32, "readwrite", "vue-ref"));
    expect(f.lower("s")).toBe(types.cell(types.array(types.str), "readwrite", "vue-shallow-ref"));
    expect(f.lower("c")).toBe(types.cell(types.option(types.i32), "read", "vue-computed"));
    expect(f.lower("w")).toBe(types.cell(types.i32, "readwrite", "vue-computed"));
    expect(f.lower("m")).toBe(types.cell(types.str, "readwrite", "vue-computed"));
    expect(f.lower("key")).toBe(types.cell(types.i32, "read", "context"));
    const inferred = (name: string) => f.lowering.lower(f.checker.getTypeAtLocation(f.node(name)), f.node(name), { plainNumber: "inferred" });
    expect(inferred("count")).toBe(f.lower("r"));
    expect(inferred("twice")).toBe(types.cell(types.i32, "read", "vue-computed"));
    expect(f.diagnostics()).toEqual([]);
  });
});
