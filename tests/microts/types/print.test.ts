import { expect, test } from "bun:test";
import type { TyId } from "../../../microts/compiler/support/ids.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { printTy } from "../../../microts/compiler/types/print.ts";
import { decl, def, field, literals, object, optional, recursive, sumId, unitId, variant } from "./helpers.ts";

test("prints TypeScript notation", () => {
  const t = new TypeInterner();
  const ab = literals(t, "a", "b");
  const handler = t.fn([t.i32], t.unit);
  const cases: [TyId, string][] = [
    [t.error, "<error>"],
    [t.unit, "undefined"],
    [t.bool, "boolean"],
    [t.i32, "i32"],
    [t.u8, "u8"],
    [t.usize, "usize"],
    [t.f64, "f64"],
    [t.str, "string"],
    [t.view, "JSX.Element"],
    [t.noderef, "NodeRef"],
    [ab, '"a" | "b"'],
    [literals(t, 1, 2), "1 | 2"],
    [literals(t, true), "true"],
    [literals(t, "true", true, "1", 1, -0.5), '"true" | true | "1" | 1 | -0.5'],
    [t.unionOf(t.internUnion("kind", [variant(t, true, field("v", t.i32)), variant(t, 0)])), "{ kind: true; v: i32 } | { kind: 0 }"],
    [literals(t, 'say "hi"\n'), '"say \\"hi\\"\\n"'],
    [t.array(t.str), "string[]"],
    [t.array(t.array(t.str)), "string[][]"],
    [t.array(ab), '("a" | "b")[]'],
    [t.array(literals(t, "a")), '"a"[]'],
    [t.array(t.option(t.i32)), "(i32 | undefined)[]"],
    [t.array(handler), "((a: i32) => void)[]"],
    [t.fixed(t.i32, 2), "[i32, i32]"],
    [t.fixed(t.i32, 100), `[${"i32, ".repeat(12)}… 88 more]`],
    [t.tuple([t.i32, t.str]), "[i32, string]"],
    [t.option(t.str), "string | undefined"],
    [t.option(ab), '"a" | "b" | undefined'],
    [t.option(handler), "((a: i32) => void) | undefined"],
    [t.cap(t.str, 16), "Cap<string, 16>"],
    [t.cap(t.array(t.i32), 4), "Cap<i32[], 4>"],
    [t.fn([t.i32, t.str], t.option(t.bool)), "(a: i32, b: string) => boolean | undefined"],
    [t.fn([], t.unit, true), "() => Promise<void>"],
    [t.task(t.unit), "Task<void>"],
    [t.newtypeOf(t.internNewtype("Ms", t.i32, "ms")), "Ms"],
    [object(t, []), "{}"],
    [object(t, [field("id", t.str), optional("label", t.str)]), "{ id: string; label?: string }"],
    [object(t, [field("a-b", t.i32, { readonly: true })]), '{ readonly "a-b": i32 }'],
    [t.param(def(3)), "T3"],
  ];
  for (const [id, text] of cases) expect(printTy(t, id)).toBe(text);
  expect(printTy(t, t.array(t.param(def(3))), { paramName: () => "Item" })).toBe("Item[]");
});

test("the kinds of MIR print an id or a supplied name", () => {
  const t = new TypeInterner();
  const ty = t.fn([t.array(t.sum(sumId(2))), t.option(t.unitref(unitId(5)))], t.unit);
  expect(printTy(t, ty)).toBe("(a: sum#2[], b: unit#5 | undefined) => void");
  const names = { sumName: (id: number) => `Closure${id}`, unitName: (id: number) => `Row${id}Ref` };
  expect(printTy(t, ty, names)).toBe("(a: Closure2[], b: Row5Ref | undefined) => void");
  expect([t.instance(), t.unitdata(unitId(5))].map((id) => printTy(t, id))).toEqual(["instance", "unitdata<unit#5>"]);
  expect(printTy(t, t.unitdata(unitId(5)), { unitName: () => "Row" })).toBe("unitdata<Row>");
});

test("prints reactive references in the words of their framework", () => {
  const t = new TypeInterner();
  const cell = (...rest: [Parameters<typeof t.cell>[1], Parameters<typeof t.cell>[2]]) => printTy(t, t.cell(t.i32, ...rest));
  expect([cell("read", "solid-signal"), cell("write", "solid-signal"), cell("readwrite", "solid-signal")]).toEqual([
    "Accessor<i32>", "Setter<i32>", "Signal<i32>",
  ]);
  expect([cell("read", "solid-memo"), cell("readwrite", "vue-ref"), cell("readwrite", "vue-shallow-ref")]).toEqual([
    "Accessor<i32>", "Ref<i32>", "ShallowRef<i32>",
  ]);
  expect([cell("read", "vue-computed"), cell("readwrite", "vue-computed"), cell("read", "context"), cell("readwrite", "vue-reactive")]).toEqual([
    "ComputedRef<i32>", "WritableComputedRef<i32>", "Context<i32>", "Reactive<i32>",
  ]);
});

test("a definition is printed by its first name", () => {
  const t = new TypeInterner();
  const feature = object(t, [field("on", t.bool)], "Feature");
  object(t, [field("on", t.bool)], "Flag");
  const mode = t.enumOf(t.internEnum(["a", "b"], "Mode"));
  const u = t.unionOf(t.internUnion("kind", [variant(t, "x"), variant(t, "y", field("n", t.i32))]));
  expect(printTy(t, t.array(feature))).toBe("Feature[]");
  expect(printTy(t, t.array(mode))).toBe("Mode[]");
  expect(printTy(t, feature, { expand: true })).toBe("{ on: boolean }");
  expect(printTy(t, mode, { expand: true })).toBe('"a" | "b"');
  expect(printTy(t, u)).toBe('{ kind: "x" } | { kind: "y"; n: i32 }');
  t.addUnionName(t.internUnion("kind", [variant(t, "x"), variant(t, "y", field("n", t.i32))]), "Shape");
  expect(printTy(t, t.option(u))).toBe("Shape | undefined");
});

test("recursive shapes end at their name, defined or not", () => {
  const t = new TypeInterner();
  const open = t.reserveShape(decl("Open"));
  expect(printTy(t, t.array(t.object(open)))).toBe("Open[]");
  const tree = recursive(t, "Tree", (self) => [field("value", t.i32), field("children", t.array(self))]);
  expect(printTy(t, tree)).toBe("Tree");
  expect(printTy(t, tree, { expand: true })).toBe("{ value: i32; children: Tree[] }");
});

test("a recursive instance shows its arguments", () => {
  const t = new TypeInterner();
  const list = (arg: TyId) => recursive(t, "List", (self) => [field("head", arg), optional("tail", self)], [arg]);
  expect(printTy(t, t.array(list(list(t.i32))))).toBe("List<List<i32>>[]");
  expect(printTy(t, list(t.str), { expand: true })).toBe("{ head: string; tail?: List<string> }");
});

test("nesting without objects does not grow the text exponentially", () => {
  const t = new TypeInterner();
  const layers: ((x: TyId) => TyId)[] = [
    (x) => t.tuple([x, t.array(x)]),
    (x) => t.fn([x, x], t.unit),
    (x) => recursive(t, "Node", () => [], [x, x]),
  ];
  for (const layer of layers) {
    let id = t.i32;
    for (let i = 0; i < 40; i++) id = layer(id);
    expect(printTy(t, id).length).toBeLessThan(500);
  }
  expect(printTy(t, t.tuple([t.tuple([t.i32, t.str]), t.fn([], t.i32)]), { maxDepth: 1 })).toBe("[[…], (…) => …]");
});

test("deep structures are cut off", () => {
  const t = new TypeInterner();
  let id = t.i32;
  for (let i = 0; i < 40; i++) id = object(t, [field("l", id), field("r", id)]);
  expect(printTy(t, id, { maxDepth: 1 })).toBe("{ l: { … }; r: { … } }");
  expect(printTy(t, id).length).toBeLessThan(500);
  expect(printTy(t, literals(t, ...Array.from({ length: 14 }, (_, i) => i)))).toEndWith("| 11 | … 2 more");
});

test("the order of construction does not show", () => {
  // Each builder interns everything it needs, so they can run in any order.
  const builders: ((t: TypeInterner) => TyId)[] = [
    (t) => object(t, [field("y", t.f32), field("x", t.f32)]),
    (t) => t.array(object(t, [field("y", t.f32), field("x", t.f32)])),
    (t) => literals(t, "up", "down"),
    (t) => t.option(literals(t, "up", "down")),
    (t) => t.unionOf(t.internUnion("kind", [variant(t, "b", optional("to", literals(t, "up", "down"))), variant(t, "a")])),
    (t) => t.fn([t.tuple([t.str, t.i32])], t.cap(t.array(t.str), 3)),
    (t) => recursive(t, "Tree", (self) => [field("z", t.i32), field("kids", t.array(self))]),
    (t) => t.substitute(object(t, [field("y", t.param(def(0))), field("x", t.f32)]), new Map([[def(0), t.f32]])),
    (t) => t.intern({ kind: "option", inner: t.option(t.str), absent: "undefined" }),
    (t) => t.option(t.str),
  ];
  const run = (order: readonly number[]) => {
    const t = new TypeInterner();
    const ids = new Map<number, TyId>();
    for (const i of order) {
      const build = builders[i];
      if (build !== undefined) ids.set(i, build(t));
    }
    const inOrder = builders.map((_, i) => ids.get(i) ?? t.error);
    return {
      texts: inOrder.map((id) => printTy(t, id, { expand: true })),
      // For each type the first builder that made an equal one.
      classes: inOrder.map((id) => inOrder.indexOf(id)),
    };
  };
  const forward = builders.map((_, i) => i);
  const expected = run(forward);
  expect(expected.classes).toEqual([0, 1, 2, 3, 4, 5, 6, 0, 8, 8]);
  for (let shift = 0; shift < builders.length; shift++) {
    const rotated = [...forward.slice(shift), ...forward.slice(0, shift)];
    expect(run(rotated)).toEqual(expected);
    expect(run(rotated.reverse())).toEqual(expected);
  }
});
