// The first variant of an enum or union is its default: the source decides which one it is,
// not the type that is lowered first and not what the checker was asked before.
import { expect, test } from "bun:test";
import { type FixtureOptions, type TypesFixture, typesFixture } from "./types-fixture.ts";

function variants(f: TypesFixture, name: string) {
  const node = f.node(name);
  const ty = f.types.get(f.lowering.lower(f.checker.getTypeAtLocation(node), node, { plainNumber: "inferred" }));
  if (ty.kind === "enum") return f.types.enumDef(ty.def).variants;
  if (ty.kind === "union") return f.types.unionDef(ty.def).variants.map((variant) => variant.tag);
  throw new Error(`${name} is ${ty.kind}`);
}

/** Lowers the names in several orders and expects the same variants each time. */
function expectOrders(source: string, expected: Readonly<Record<string, readonly (string | number | boolean)[]>>, options?: FixtureOptions): void {
  const names = Object.keys(expected);
  const step = names.map((_, i) => names[(i * 7 + 3) % names.length] ?? "");
  for (const order of [names, [...names].reverse(), step, [...step].reverse()]) {
    const f = typesFixture(source, options);
    for (const name of order) variants(f, name);
    expect(Object.fromEntries(names.map((name) => [name, variants(f, name)]))).toEqual(expected);
    expect(f.diagnostics()).toEqual([]);
  }
}

test("a literal set has the order of the first place that writes it", () => {
  expectOrders(
    `
    declare const flag: boolean;
    type State = "on" | "off" | 1 | true; declare const state: State; declare const reversed: true | 1 | "off" | "on";
    declare const holder: { s: 1 | "on" | true | "off" }; const field = holder.s;
    enum Level { High = 5, Low = 0 } declare const level: Level; declare const digits: 0 | 5;
    const MODES = ["fast", "exact", "draft"] as const; declare const mode: (typeof MODES)[number]; declare const modes: "draft" | "exact" | "fast";
    interface Point { y: i32; x: i32 } declare const keys: keyof Point; declare const axes: "x" | "y";
    const inferred = flag ? "zeta" : "alpha"; type All = "r" | "q" | "p"; declare const some: Exclude<All, "q">;
  `,
    {
      state: ["on", "off", 1, true],
      reversed: ["on", "off", 1, true],
      field: ["on", "off", 1, true],
      level: [5, 0],
      digits: [5, 0],
      mode: ["fast", "exact", "draft"],
      modes: ["fast", "exact", "draft"],
      keys: ["y", "x"],
      axes: ["y", "x"],
      // Written nowhere: the order of the values.
      inferred: ["alpha", "zeta"],
      some: ["p", "r"],
    },
  );
});

test("a union has the order of its first declaration", () => {
  expectOrders(
    `
    interface Circle { kind: "circle"; r: f32 } interface Rect { kind: "rect"; w: f32 }
    type Shape = Rect | Circle; type Again = Circle | Rect; type Copy = { kind: "circle"; r: f32 } | { kind: "rect"; w: f32 };
    declare const shape: Shape; declare const again: Again; declare const copy: Copy; declare const inline: Circle | Rect;
    declare const flag: boolean; declare const rect: Rect; declare const circle: Circle; const picked = flag ? circle : rect;
    interface Done<T> { state: "done"; value: T } interface Idle { state: "idle" }
    interface Job<T> { now: Idle | Done<T> } interface Task<T> { now: Done<T> | Idle }
    declare const job: Job<i32>; declare const task: Task<i32>; const ofJob = job.now; const ofTask = task.now;
    type Result<T> = { ok: true; value: T } | { ok: false }; declare function make<T>(value: T): Result<T>; declare const n: i32;
    const made = make(n); declare const swapped: { ok: false } | { ok: true; value: i32 };
    const one = flag ? { tag: 2 as const, a: n } : { tag: 1 as const };
  `,
    {
      shape: ["rect", "circle"],
      again: ["rect", "circle"],
      copy: ["rect", "circle"],
      inline: ["rect", "circle"],
      picked: ["rect", "circle"],
      ofJob: ["idle", "done"],
      ofTask: ["idle", "done"],
      made: [true, false],
      swapped: [true, false],
      one: [1, 2],
    },
  );
});

test("the order in an application file wins over the order in a library", () => {
  const files = { "node_modules/lib/index.d.ts": `export type Side = "right" | "left"; export type Turn = "up" | "down" | "flat";` };
  expectOrders(
    `
    import type { Side, Turn } from "./node_modules/lib/index.d.ts";
    declare const turn: Turn; declare const side: Side; declare const own: "left" | "right";
  `,
    { turn: ["up", "down", "flat"], side: ["left", "right"], own: ["left", "right"] },
    { files },
  );
});

test("a mapped type over a union has the order of the object or of the set its keys come from", () => {
  const source = `
    interface User { id: i32; name: string; age: i32 }
    declare const picked: Pick<User, "age" | "id">; declare const counts: Record<"odd" | "even", i32>;
    declare const both: Pick<User, "name" | "id"> & { extra: i32 }; declare const own: { [K in "b" | "a"]: K };
  `;
  // Another file makes the same literal types first, in the other order.
  const other = `export type Other = "age" | "id"; export type Names = "name" | "id"; export type Kind = "even" | "none"; export type Ab = "a" | "c";`;
  for (const first of ["", 'import type { Other } from "./first.ts"; declare const unused: Other;']) {
    const f = typesFixture(first + source, { files: { "first.ts": other } });
    const shown = ["picked", "counts", "both", "own"].map((name) => f.show(name, { expand: true }));
    expect(shown).toEqual(["{ id: i32; age: i32 }", "{ odd: i32; even: i32 }", "{ id: i32; name: string; extra: i32 }", '{ b: "b"; a: "a" }']);
  }
});

test("a union that only a library writes has the order of the library", () => {
  const files = {
    "node_modules/lib/shapes.d.ts": `export interface Dot { kind: "dot"; x: number } export interface Line { kind: "line"; y: number }`,
    "node_modules/lib/index.d.ts": `import type { Dot, Line } from "./shapes.d.ts"; export interface Scene { item: Line | Dot }`,
  };
  const f = typesFixture(`import type { Scene } from "./node_modules/lib/index.d.ts"; declare const scene: Scene; const item = scene.item;`, { files });
  expect(variants(f, "item")).toEqual(["line", "dot"]);
});

test("a library can write a text of the set with an escape", () => {
  const files = { "node_modules/lib/index.d.ts": 'export interface Menu { dish: "th\\u00e9" | "caf\\u00e9" }' };
  const f = typesFixture(`import type { Menu } from "./node_modules/lib/index.d.ts"; declare const menu: Menu; const dish = menu.dish;`, { files });
  expect(variants(f, "dish")).toEqual(["th\u00e9", "caf\u00e9"]);
});
