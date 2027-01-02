import { describe, expect, test } from "bun:test";
import ts from "typescript";
import { Session } from "../../../microts/compiler/driver/session.ts";
import { memorySourceHost } from "../../../microts/compiler/driver/source-host.ts";
import { createProgram } from "../../../microts/compiler/syntax/program.ts";
import { WELL_KNOWN } from "../../../microts/compiler/syntax/wellknown.ts";
import { fixture, show } from "./fixtures.ts";

const solid = fixture("solid", {
  "direct.ts": `
    import { createSignal, onCleanup, type Accessor, type Setter, type Context, createContext } from "solid-js";
    import { createMemo } from "@pocketjs/framework/solid/reactive";
    import { For, View } from "@pocketjs/framework/solid/components";
    import { onMount } from "@pocketjs/framework/solid/lifecycle";
    import { f32, frames, len, type Cap, type Color, type Px, type StyleClass, type i32 } from "@pocketjs/framework/solid/std";
    import { BTN } from "@pocketjs/framework/input";
    import { animate, createNodeRef, type NodeSlot } from "@pocketjs/framework/animation";
    declare const num: i32; declare const px: Px; declare const color: Color;
    declare const cap: Cap<i32[], 4>; declare const style: StyleClass;
    declare const get: Accessor<i32>; declare const set: Setter<i32>; declare const ctx: Context<i32>; declare const slot: NodeSlot;
    const signal = createSignal(0);
    const memo = createMemo(() => 1);
    const mounted = onMount(() => {});
    const cleaned = onCleanup(() => {});
    const length = len("a");
    const wait = frames(1);
    const float = f32(1);
    const ref = createNodeRef();
    const moved = animate(ref, "opacity", 1);
    const list = For({ each: [1], by: x => x, children: () => null });
    const view = View({});
    const button = BTN.CROSS;
    const wrapped = (createSignal!)(0);
  `,
  "renamed.ts": `
    import { createSignal as cs, type Accessor as A } from "solid-js";
    import { len as size, type i32 as Int } from "@pocketjs/framework/solid/std";
    declare const get: A<Int>; declare const num: Int;
    const signal = cs(0);
    const length = size("a");
  `,
  "namespace.ts": `
    import * as S from "solid-js";
    import * as std from "@pocketjs/framework/solid/std";
    declare const get: S.Accessor<std.i32>; declare const num: std.i32; declare const el: S.JSX.Element;
    const signal = S.createSignal(0);
    const length = std.len("a");
  `,
  "barrel.ts": `
    export { createSignal as make, type Accessor } from "solid-js";
    export * from "@pocketjs/framework/solid/std";
    export * as solid from "solid-js";
  `,
  "reexport.ts": `
    import { make, len, solid, type Accessor, type i32 } from "./barrel.ts";
    declare const get: Accessor<i32>; declare const num: i32;
    const signal = make(0);
    const length = len("a");
    const nested = solid.createSignal(0);
  `,
  "user.ts": `
    type i32 = number & { readonly __type?: "i32" };
    interface Accessor<T> { (): T }
    function createSignal(n: number): number { return n; }
    const std = { len: (s: string) => s.length };
    declare const num: i32; declare const get: Accessor<i32>;
    const signal = createSignal(0);
    const length = std.len("a");
    const plain = 1 as number;
    export {};
  `,
  "other.ts": `
    import { createResource, createRoot } from "solid-js";
    import { createModelRegion } from "@pocketjs/framework/solid/reactive";
    const resource = createResource(() => 1);
    const root = createRoot(() => 1);
    const region = createModelRegion();
  `,
  "erased.ts": `
    import { createSignal, type Accessor, type JSX, type Setter } from "solid-js";
    import { clamp, type Cap, type Color, type Px, type StyleClass, type i32, type f32 } from "@pocketjs/framework/solid/std";
    declare function f<T>(): T;
    declare function first<T>(xs: readonly T[]): T;
    declare const xs: i32[];
    declare const flag: boolean;
    type Id = i32; type Id2 = Id;
    type Name = Cap<string, 8>;
    type Rows<T> = Cap<T[], 16>;
    type SetCount = Setter<i32>;
    type SetOf<T> = Setter<T>;
    type SetList<T> = Setter<T[]>;
    type Lazy = () => i32;
    type ItemId = i32 & { readonly __newtype?: "ItemId" };
    declare const chain: Id2; declare const name: Name; declare const rows: Rows<i32>;
    declare const setCount: SetCount; declare const setOf: SetOf<i32>; declare const setList: SetList<i32>;
    declare const item: ItemId; declare const lazy: Lazy;
    declare const nonNull: NonNullable<i32>; declare const nonNullPx: NonNullable<Px>;
    declare const nonNullColor: NonNullable<Color>; declare const nonNullStyle: NonNullable<StyleClass>;
    declare const nonNullItem: NonNullable<ItemId>; declare const mixed: i32 & f32;
    declare const child: NonNullable<JSX.Element>; declare const slotOrFn: JSX.Element | Lazy;
    const inferred = f<i32>();
    const element = first(xs);
    const mapped = xs.map(x => x);
    const chosen = flag ? f<i32>() : f<i32>();
    const clamped = clamp(f<i32>(), 0, 1);
    const [count, setter] = createSignal<i32>(0);
    const pair: { a: Id; b?: Px } = { a: 1 };
    const { a, b } = pair;
  `,
  "access.ts": `
    import * as S from "solid-js";
    import { createMemo, createSignal, type Accessor } from "solid-js";
    import * as std from "@pocketjs/framework/solid/std";
    import type { Px, i32 } from "@pocketjs/framework/solid/std";
    declare module "solid-js" { interface Extension { readonly x: number } }
    type BrandOf<T> = T extends number & infer B ? B : never;
    declare const key: "len";
    declare const brand: BrandOf<i32>; declare const crossed: i32 & Px;
    const literal = S["createSignal"](0);
    const nested = (std["len"])("a");
    const computed = std[key]("a");
    const instantiated = (createSignal<number>)(0);
    const optional = createMemo?.(() => 1);
    function shadow(createSignal: (n: number) => number) { const shadowed = createSignal(0); return shadowed; }
    function local<T>(v: T) { type L = Accessor<T>; return null! as L; }
    const augmented = local<i32>(1);
  `,
  "view.tsx": `
    import { View } from "@pocketjs/framework/solid/components";
    const el = <View />;
    export const Panel = () => <View />;
    const made = Panel();
  `,
});

const vue = fixture("vue", {
  "direct.ts": `
    import { computed, defineProps as macro, onMounted, ref, shallowRef, type ComputedRef, type Ref, type ShallowRef } from "vue";
    import { watchEffect } from "@pocketjs/framework/vue-vapor/reactive";
    import { onUnmounted } from "@pocketjs/framework/vue-vapor/lifecycle";
    import { Text } from "@pocketjs/framework/vue-vapor/components";
    import { BTN } from "@pocketjs/framework/vue-vapor/input";
    import { len, type i32 } from "@pocketjs/framework/vue-vapor/std";
    const count = ref<i32>(0);
    const shallow = shallowRef<i32>(0);
    const double = computed(() => count.value * 2);
    const watched = watchEffect(() => {});
    const mounted = onMounted(() => {});
    const unmounted = onUnmounted(() => {});
    const length = len("a");
    const text = Text({});
    const button = BTN.CROSS;
    const props = defineProps<{ n: i32 }>();
    const imported = macro<{ n: i32 }>();
    declare const r: Ref<i32>; declare const s: ShallowRef<i32>; declare const c: ComputedRef<i32>;
    declare const erased: NonNullable<ShallowRef<i32>>;
  `,
  "namespace.ts": `
    import * as Vue from "vue";
    import { ref as make } from "vue";
    const count = Vue.ref(0);
    const renamed = make(0);
  `,
  "global.ts": `
    declare module "vue" { interface GlobalComponents { readonly A: 1 } }
    const options = defineOptions({ name: "x" });
    const model = defineModel<number>();
    export {};
  `,
  "stick.ts": `
    import { analogX, onFrame } from "@pocketjs/framework/vue-vapor/lifecycle";
    import "@pocketjs/framework/solid/lifecycle"; // exports the same analogX
    const x = analogX();
    const frame = onFrame(() => {});
  `,
  "user.ts": `
    function ref(n: number): number { return n; }
    const count = ref(0);
    export {};
  `,
});

test("the fixtures type-check", () => {
  for (const f of [solid, vue]) {
    f.program.reportTsDiagnostics();
    expect(f.session.diagnostics.all().map((d) => `${f.session.sources.format(d.primary)} ${d.message}`)).toEqual([]);
  }
});

describe("direct imports", () => {
  test("Solid calls", () => {
    const names = ["signal", "memo", "mounted", "cleaned", "length", "wait", "float", "ref", "moved", "list", "view", "wrapped"];
    expect(names.map((name) => solid.callee("direct.ts", name))).toEqual([
      "solid solid createSignal",
      "solid solid createMemo",
      "solid lifecycle onMount",
      "solid lifecycle onCleanup",
      "core std len",
      "core task frames",
      "core numeric f32",
      "core animation createNodeRef",
      "core animation animate",
      "solid solid KeyedFor",
      "solid component View",
      "solid solid createSignal",
    ]);
  });

  test("Solid types", () => {
    const names = ["num", "px", "color", "cap", "style", "get", "set", "ctx", "slot"];
    expect(names.map((name) => solid.type("direct.ts", name))).toEqual([
      "core numeric i32",
      "core unit px",
      "core unit color",
      "core type Cap",
      "core type StyleClass",
      "solid type Accessor",
      "solid type Setter",
      "solid type Context",
      "core type NodeRef",
    ]);
  });

  test("Vue calls and types", () => {
    const calls = ["count", "shallow", "double", "watched", "mounted", "unmounted", "length", "text", "props", "imported"];
    expect(calls.map((name) => vue.callee("direct.ts", name))).toEqual([
      "vue vue ref",
      "vue vue shallowRef",
      "vue vue computed",
      "vue vue watchEffect",
      "vue lifecycle onMounted",
      "vue lifecycle onUnmounted",
      "core std len",
      "vue component Text",
      "vue vue defineProps", // the ambient macro
      "vue vue defineProps",
    ]);
    const types = ["r", "s", "c", "count", "shallow", "double", "erased"];
    expect(types.map((name) => vue.type("direct.ts", name))).toEqual([
      "vue type Ref",
      "vue type ShallowRef",
      "vue type ComputedRef",
      "vue type Ref",
      "vue type ShallowRef",
      "vue type ComputedRef",
      "vue type ShallowRef",
    ]);
  });

  test("a constant table is recognised in a member access", () => {
    for (const f of [solid, vue]) {
      let found: string | undefined;
      const visit = (node: ts.Node): void => {
        if (ts.isPropertyAccessExpression(node) && node.name.text === "CROSS") {
          found = show(f.known.classifyExpression(node.expression));
        }
        ts.forEachChild(node, visit);
      };
      visit(f.file("direct.ts"));
      expect(found).toBe("core input BTN");
    }
  });
});

describe("indirect imports", () => {
  test.each(["renamed.ts", "namespace.ts", "reexport.ts"])("%s", (file) => {
    expect(solid.callee(file, "signal")).toBe("solid solid createSignal");
    expect(solid.callee(file, "length")).toBe("core std len");
    expect(solid.type(file, "get")).toBe("solid type Accessor");
    expect(solid.type(file, "num")).toBe("core numeric i32");
  });

  test("a namespace member and a re-exported namespace", () => {
    expect(solid.type("namespace.ts", "el")).toBe("solid type JSX.Element");
    expect(solid.callee("reexport.ts", "nested")).toBe("solid solid createSignal");
    expect(vue.callee("namespace.ts", "count")).toBe("vue vue ref");
    expect(vue.callee("namespace.ts", "renamed")).toBe("vue vue ref");
  });
});

test("access by a string literal and a callee with type arguments", () => {
  const names = ["literal", "nested", "instantiated", "optional", "computed", "shadowed"];
  expect(names.map((name) => solid.callee("access.ts", name))).toEqual([
    "solid solid createSignal",
    "core std len",
    "solid solid createSignal",
    "solid solid createMemo",
    undefined, // the key is a value, not part of the syntax
    undefined,
  ]);
});

test("a brand alone and an intersection of two number types are no well-known type", () => {
  for (const name of ["brand", "crossed"]) expect([name, solid.type("access.ts", name)]).toEqual([name, undefined]);
});

test("a module the application augments keeps its symbols", () => {
  const match = solid.known.matchType(solid.typeOf("access.ts", "augmented"));
  expect(show(match?.wellKnown)).toBe("solid type Accessor");
  expect(match?.args?.map((arg) => show(solid.known.classifyType(arg)))).toEqual(["core numeric i32"]);
  expect(vue.callee("global.ts", "model")).toBe("vue vue defineModel");
});

test("an ambient macro without a meaning is unsupported", () => {
  expect(vue.callee("global.ts", "options")).toBe("vue unsupported vue defineOptions");
});

test("an unsupported value that modules of both frameworks export has no owning framework", () => {
  expect(vue.callee("stick.ts", "x")).toBe("core unsupported @pocketjs/framework/solid/lifecycle analogX");
  expect(vue.callee("stick.ts", "frame")).toBe("vue unsupported @pocketjs/framework/vue-vapor/lifecycle onFrame");
});

test("user declarations with well-known names are not recognised", () => {
  for (const name of ["signal", "length"]) expect(solid.callee("user.ts", name)).toBeUndefined();
  for (const name of ["num", "get", "plain"]) expect(solid.type("user.ts", name)).toBeUndefined();
  expect(vue.callee("user.ts", "count")).toBeUndefined();
});

test("other values of a well-known module are unsupported, not unknown", () => {
  expect(solid.callee("other.ts", "resource")).toBe("solid unsupported solid-js createResource");
  expect(solid.callee("other.ts", "root")).toBe("solid unsupported solid-js createRoot");
  expect(solid.callee("other.ts", "region")).toBe("solid unsupported @pocketjs/framework/solid/reactive createModelRegion");
});

describe("types whose alias the checker replaced or dropped", () => {
  test("i32 through aliases and inference", () => {
    for (const name of ["chain", "inferred", "element", "chosen", "clamped", "a"]) {
      expect([name, solid.type("erased.ts", name)]).toEqual([name, "core numeric i32"]);
    }
  });

  test("brands identify a rebuilt type", () => {
    // NonNullable takes the alias position of the type it rebuilds.
    expect(solid.typeOf("erased.ts", "nonNull").aliasSymbol?.name).not.toBe("i32");
    const names = ["nonNull", "nonNullPx", "nonNullColor", "nonNullStyle"];
    expect(names.map((name) => solid.type("erased.ts", name))).toEqual([
      "core numeric i32",
      "core unit px",
      "core unit color",
      "core type StyleClass",
    ]);
  });

  test("a type with a further brand is not the type it is built from", () => {
    for (const name of ["item", "nonNullItem", "mixed", "slotOrFn"]) {
      expect([name, solid.type("erased.ts", name)]).toEqual([name, undefined]);
    }
  });

  test("a capacity keeps its base and its bound", () => {
    const { checker } = solid.program;
    for (const [name, base, bound] of [
      ["name", "string", 8],
      ["rows", "i32[]", 16],
    ] as const) {
      const match = solid.known.matchType(solid.typeOf("erased.ts", name));
      expect(show(match?.wellKnown)).toBe("core type Cap");
      if (match?.brand === undefined) throw new Error("no brand");
      expect(checker.typeToString(match.brand.base)).toBe(base);
      expect(match.brand.payload.isNumberLiteral() && match.brand.payload.value).toBe(bound);
    }
  });

  test("type arguments survive user aliases where they can be derived", () => {
    const args = (name: string) => solid.known.matchType(solid.typeOf("erased.ts", name))?.args?.map((t) => show(solid.known.classifyType(t)));
    expect(args("setter")).toEqual(["core numeric i32"]);
    expect(args("setCount")).toEqual(["core numeric i32"]);
    expect(args("setOf")).toEqual(["core numeric i32"]);
    expect(solid.type("erased.ts", "setList")).toBe("solid type Setter");
    expect(args("setList")).toBeUndefined();
    expect(solid.type("erased.ts", "lazy")).toBeUndefined();
  });

  test("view content", () => {
    expect(solid.type("erased.ts", "child")).toBe("solid type JSX.Element");
    for (const name of ["el", "made"]) expect(solid.type("view.tsx", name)).toBe("solid type JSX.Element");
  });
});

test("the library is known to a program that does not import it", () => {
  const f = fixture("solid", {
    "a.ts": `
      import type { ActionHandlerProps } from "@pocketjs/framework/solid/components";
      export const onPress: NonNullable<ActionHandlerProps["onPress"]> = (pressed) => {};
      import { AxisHandler } from "@pocketjs/framework/solid/components";
      AxisHandler({ axis: "primary", onDelta: (delta) => {} });
    `,
  });
  expect(f.type("a.ts", "delta")).toBe("core numeric i32");
});

test("modules that do not resolve are absent", () => {
  const session = new Session({
    app: { rootDir: "/app", entry: "/app/App.tsx", framework: "solid" },
    host: memorySourceHost({
      "/app/App.tsx": `import { createSignal } from "solid-js"; export const s = createSignal(0);`,
      "/app/node_modules/solid-js/package.json": `{ "name": "solid-js", "types": "index.d.ts" }`,
      "/app/node_modules/solid-js/index.d.ts": "export declare function createSignal<T>(value: T): [() => T, (value: T) => void];",
    }),
  });
  const program = createProgram(session, ["/app/App.tsx"]);
  const statement = program.sourceFile("/app/App.tsx")?.statements[1];
  const call = statement && ts.isVariableStatement(statement) && statement.declarationList.declarations[0]?.initializer;
  if (!call || !ts.isCallExpression(call)) throw new Error("no call");
  const wellKnown = session.table(WELL_KNOWN).classifyCallee(call);
  expect(show(wellKnown)).toBe("solid solid createSignal");
  expect(wellKnown?.dialect).toBe("solid");
});
