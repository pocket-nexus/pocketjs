import { expect, test } from "bun:test";
import { bug, CompilerBug } from "../../../microts/compiler/support/assert.ts";
import type { TyId } from "../../../microts/compiler/support/ids.ts";
import { type StrRepr, TypeFacts } from "../../../microts/compiler/types/facts.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { decl, def, field, literals, object, optional, recursive, sumId, unitId, variant } from "./helpers.ts";

/** The facts that hold, as a compact row. */
function row(f: TypeFacts, id: TyId): string {
  const facts = {
    copy: f.copy(id),
    drop: f.needsDrop(id),
    heap: f.hasHeap(id),
    eq: f.eq(id),
    default: f.defaultable(id),
    display: f.display(id),
    recursive: f.recursive(id),
  };
  return Object.entries(facts).filter(([, holds]) => holds).map(([name]) => name).join(" ");
}

function setup(): { t: TypeInterner; f: TypeFacts } {
  const t = new TypeInterner();
  return { t, f: new TypeFacts(t) };
}

test("scalars, strings and containers", () => {
  const { t, f } = setup();
  const scalar = "copy eq default display";
  for (const id of [t.bool, t.i32, t.u64, t.usize, t.f32, t.error, literals(t, "a", "b")]) expect(row(f, id)).toBe(scalar);
  expect(row(f, t.newtypeOf(t.internNewtype("Ms", t.i32, "ms")))).toBe(scalar);
  expect(row(f, t.unit)).toBe("copy eq default");
  expect(row(f, t.never)).toBe("copy eq");
  expect(row(f, t.noderef)).toBe("copy eq");
  expect(row(f, t.str)).toBe("drop heap eq default display");
  expect(row(f, t.newtypeOf(t.internNewtype("Name", t.str)))).toBe("drop heap eq default display");
  expect(row(f, t.array(t.i32))).toBe("drop heap eq default");
});

test("capacities are inline storage", () => {
  const { t, f } = setup();
  expect(row(f, t.cap(t.str, 8))).toBe("eq default display");
  expect(row(f, t.cap(t.array(t.i32), 8))).toBe("eq default");
  expect(row(f, t.cap(t.array(t.str), 8))).toBe("drop heap eq default");
});

test("aggregates follow their members through every level", () => {
  const { t, f } = setup();
  const point = object(t, [field("x", t.i32), optional("y", t.f32)]);
  const plain = [point, t.fixed(point, 4), t.tuple([point, t.bool]), object(t, [field("p", t.option(point))])];
  for (const id of plain) expect(row(f, id)).toBe("copy eq default");
  const label = object(t, [field("p", point), field("text", t.str)]);
  const owning = [label, t.fixed(label, 4), t.tuple([point, label]), object(t, [optional("l", label)])];
  for (const id of owning) expect(row(f, id)).toBe("drop heap eq default");
  expect(f.copy(t.tuple([t.i32, t.cap(t.str, 4)]))).toBe(false);
});

test("an empty fixed array does not depend on its element", () => {
  const { t, f } = setup();
  // Rust has no Copy for [String; 0]; the empty tuple is the type of `[]`.
  expect(t.fixed(t.str, 0)).toBe(t.tuple([]));
  expect(row(f, t.fixed(t.str, 0))).toBe("copy eq default");
});

test("a union follows all variants and defaults to the first", () => {
  const { t, f } = setup();
  const dot = variant(t, "dot", field("x", t.i32));
  const text = variant(t, "text", field("s", t.str));
  const node = variant(t, "node", field("ref", t.noderef));
  const union = (...variants: (typeof dot)[]) => t.unionOf(t.internUnion("kind", variants));
  expect(row(f, union(dot, variant(t, "none")))).toBe("copy eq default");
  expect(row(f, union(dot, text))).toBe("drop heap eq default");
  expect(row(f, union(dot, node))).toBe("copy eq default");
  expect(row(f, union(node, text))).toBe("drop heap eq");
});

test("recursion through an array needs no box", () => {
  const { t, f } = setup();
  const tree = recursive(t, "Tree", (self) => [field("value", t.i32), field("children", t.array(self))]);
  expect(row(f, tree)).toBe("drop heap eq default");
  expect(row(f, t.array(tree))).toBe("drop heap eq default");
});

test("inline recursion is boxed: no copy, heap and drop", () => {
  const { t, f } = setup();
  const list = recursive(t, "List", (self) => [field("value", t.i32), optional("next", self)]);
  expect(row(f, list)).toBe("drop heap eq default recursive");
  expect(row(f, t.option(list))).toBe("drop heap eq default recursive");
  expect(row(f, object(t, [field("list", list)]))).toBe("drop heap eq default");
  // Every value of this type contains another one, so there is no first value.
  expect(row(f, recursive(t, "Endless", (self) => [field("next", self)]))).toBe("drop heap eq recursive");
});

test("mutual recursion gives the same answers from either side", () => {
  for (const order of [[0, 1], [1, 0]]) {
    const { t, f } = setup();
    const [a, b] = [t.reserveShape(decl("A")), t.reserveShape(decl("B"))];
    t.defineShape(a, [field("n", t.i32), optional("b", t.object(b))]);
    t.defineShape(b, [field("a", t.object(a)), field("m", t.i32)]);
    const ids = [t.object(a), t.object(b)];
    for (const i of order) expect(row(f, ids[i] ?? t.error)).toBe("drop heap eq default recursive");
  }
});

test("a recursive union is defaultable through a first variant that ends", () => {
  const { t, f } = setup();
  const branch = t.reserveShape(decl("Branch"));
  const tree = t.unionOf(t.internUnion("kind", [variant(t, "leaf", field("n", t.i32)), { tag: "branch", shape: branch }]));
  t.defineShape(branch, [field("kind", literals(t, "branch")), field("left", tree), field("right", tree)]);
  expect(row(f, tree)).toBe("drop heap eq default recursive");
});

test("static strings are copy after the representation changed", () => {
  const t = new TypeInterner();
  let repr: StrRepr = "owned";
  const f = new TypeFacts(t, { fieldStr: () => repr });
  const label = object(t, [field("text", t.str)]);
  expect(f.copy(label)).toBe(false);
  repr = "static";
  expect(f.copy(label)).toBe(false);
  f.reset();
  expect(row(f, label)).toBe("copy eq default");
  expect(f.copy(t.cap(t.str, 4))).toBe(false);
});

test("each field has its own string representation", () => {
  const t = new TypeInterner();
  const text = t.internShape([field("text", t.str)]);
  const inner = t.object(text);
  const f = new TypeFacts(t, { fieldStr: (shape, name) => (shape !== text && name !== "id" ? "static" : "owned") });
  expect(f.copy(object(t, [field("label", t.str), optional("pair", t.tuple([t.str, t.i32]))]))).toBe(true);
  expect(f.copy(object(t, [field("label", t.str), field("id", t.str)]))).toBe(false);
  // The decision for a field ends at the next object.
  expect(f.copy(object(t, [field("inner", inner)]))).toBe(false);
  // An array is on the heap whatever its elements are.
  expect(f.hasHeap(object(t, [field("labels", t.array(t.str))]))).toBe(true);
});

test("a string outside an object takes the representation of its location", () => {
  const { t, f } = setup();
  const pair = t.tuple([t.str, t.option(t.str), t.i32]);
  const facts = (str: StrRepr) => [f.copy(pair, str), f.needsDrop(pair, str), f.hasHeap(pair, str)];
  for (let round = 0; round < 2; round++) {
    expect(facts("static")).toEqual([true, false, false]);
    expect(facts("owned")).toEqual([false, true, true]);
  }
  expect(f.copy(object(t, [field("text", t.str)]), "static")).toBe(false);
  expect(f.copy(t.cap(t.str, 4), "static")).toBe(false);
});

test("functions are opaque: their environment may hold a string", () => {
  const { t, f } = setup();
  const fn = t.fn([t.i32], t.unit);
  expect(row(f, fn)).toBe("drop heap");
  expect(row(f, object(t, [field("onPress", fn)]))).toBe("drop heap");
});

test("a unit reference is a plain comparable value", () => {
  const { t, f } = setup();
  const ref = t.unitref(unitId(0));
  expect(row(f, ref)).toBe("copy eq");
  expect(row(f, t.tuple([ref, t.i32]))).toBe("copy eq");
  expect(row(f, t.option(ref))).toBe("copy eq default");
});

test("an instance reference is a plain comparable value", () => {
  const { t, f } = setup();
  expect(row(f, t.instance())).toBe("copy eq");
  expect(row(f, t.array(t.instance()))).toBe("drop heap eq default");
});

test("the storage of a unit instance has no value facts", () => {
  const { t, f } = setup();
  const data = t.unitdata(unitId(0));
  const facts = [f.copy, f.needsDrop, f.hasHeap, f.eq, f.defaultable, f.display].map((fact) => () => fact.call(f, data));
  for (const fact of [...facts, ...facts]) expect(fact).toThrow(CompilerBug);
  expect(f.recursive(data)).toBe(false);
});

test("literals of every kind are scalars", () => {
  const { t, f } = setup();
  for (const id of [literals(t, true), literals(t, 1, 2), literals(t, false, 1, "a")]) expect(row(f, id)).toBe("copy eq default display");
});

test("a sum without a query is opaque", () => {
  const { t, f } = setup();
  const sum = t.sum(sumId(0));
  expect(row(f, sum)).toBe("drop heap");
  expect(row(f, t.option(sum))).toBe("drop heap default");
  expect(f.copy(sum, "static")).toBe(false);
});

/** Facts over sums given by the types of their fields, indexed by SumId. */
function withSums(t: TypeInterner, sums: readonly (readonly TyId[])[]): TypeFacts {
  return new TypeFacts(t, undefined, { fields: (id) => sums[id] ?? bug(`no sum ${id}`) });
}

test("a sum follows the fields of all its variants", () => {
  const t = new TypeInterner();
  const sum = (n: number) => t.sum(sumId(n));
  const f = withSums(t, [
    [],
    [t.unitref(unitId(0)), t.i32],
    [t.i32, t.str],
    [t.cap(t.str, 8)],
    [sum(1), t.tuple([t.bool, sum(1)])],
    [t.bool, sum(2)],
    [t.i32, t.view],
  ]);
  const rows = ["copy eq", "copy eq", "drop heap eq", "eq", "copy eq", "drop heap eq", "drop heap"];
  rows.forEach((expected, n) => expect(row(f, sum(n))).toBe(expected));
  expect(row(f, object(t, [field("onPress", sum(1))]))).toBe("copy eq");
  expect(row(f, object(t, [field("onPress", sum(6))]))).toBe("drop heap");
  // The representation at the location of the sum does not reach into its fields.
  expect(f.copy(sum(2), "static")).toBe(false);
});

test("recursion through the fields of a sum ends", () => {
  const t = new TypeInterner();
  const sum = (n: number) => t.sum(sumId(n));
  const f = withSums(t, [
    [t.i32, t.array(sum(0))],
    [t.i32, t.option(sum(1))],
    [object(t, [field("next", sum(3))])],
    [sum(2)],
    [t.array(sum(4)), t.view],
  ]);
  const rows = ["drop heap eq", "drop heap eq recursive", "drop heap eq recursive", "drop heap eq recursive", "drop heap"];
  rows.forEach((expected, n) => expect(row(f, sum(n))).toBe(expected));
});

test("a changed sum takes effect after a reset", () => {
  const t = new TypeInterner();
  let fields = [t.str];
  const f = new TypeFacts(t, undefined, { fields: () => fields });
  const sum = t.sum(sumId(0));
  expect(row(f, sum)).toBe("drop heap eq");
  fields = [t.i32];
  expect(f.copy(sum)).toBe(false);
  f.reset();
  expect(row(f, sum)).toBe("copy eq");
});

test("cells, views and tasks are not data", () => {
  const { t, f } = setup();
  const ref = t.cell(t.i32, "readwrite", "vue-ref");
  for (const id of [ref, t.view, t.task(t.unit)]) {
    expect(() => f.eq(id)).toThrow(CompilerBug);
    expect(() => f.defaultable(id)).toThrow(CompilerBug);
    expect(f.copy(id)).toBe(false);
    // An aggregate may hold one; it has no equality and no default then.
    const holder = object(t, [field("x", id)]);
    expect([f.eq(holder), f.defaultable(holder)]).toEqual([false, false]);
  }
});

test("a type parameter has no facts, and a failed query leaves no answer", () => {
  const { t, f } = setup();
  const T = t.param(def(0));
  for (const id of [T, object(t, [field("x", T)])]) {
    for (let round = 0; round < 2; round++) {
      expect(() => f.copy(id)).toThrow(CompilerBug);
      expect(() => f.eq(id)).toThrow(CompilerBug);
      expect(() => f.defaultable(id)).toThrow(CompilerBug);
      expect(() => f.recursive(id)).toThrow(CompilerBug);
    }
  }
  expect(() => f.display(T)).toThrow(CompilerBug);
});
