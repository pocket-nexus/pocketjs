import { expect, test } from "bun:test";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import { type FileId, idOf, type ShapeId, type TyId } from "../../../microts/compiler/support/ids.ts";
import { Interner, StringInterner } from "../../../microts/compiler/support/intern.ts";
import { Span } from "../../../microts/compiler/support/span.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { compareLiterals, sortLiterals, type Words, tyWords, wordOps } from "../../../microts/compiler/types/keys.ts";
import { expectKind, isInteger, isKind, isMirOnlyKind, isNonData, isNumeric, isPlaceOnly, type Ty } from "../../../microts/compiler/types/ty.ts";
import { classDecl, decl, def, field, instance, literals, object, optional, recursive, sumId, unitId, variant } from "./helpers.ts";

const shapeOf = (t: TypeInterner, id: TyId) => expectKind(t.get(id), "object").shape;

test("well-known types are distinct and found again by structure", () => {
  const t = new TypeInterner();
  const known = [
    t.error, t.never, t.unit, t.bool, t.i8, t.i16, t.i32, t.i64, t.u8, t.u16, t.u32, t.u64,
    t.usize, t.f32, t.f64, t.str, t.view, t.noderef,
  ];
  expect(new Set(known).size).toBe(known.length);
  for (const id of known) expect(t.intern(t.get(id))).toBe(id);
  expect(t.get(t.u16)).toEqual({ kind: "int", bits: 16, signed: false });
  expect(t.get(t.f32)).toEqual({ kind: "float", bits: 32 });
});

test("equal structure gives one id, different structure gives different ids", () => {
  const t = new TypeInterner();
  const make = (): TyId[] => [
    t.array(t.i32),
    t.array(t.u32),
    t.fixed(t.i32, 2),
    t.fixed(t.i32, 3),
    t.tuple([]),
    t.tuple([t.i32]),
    t.tuple([t.i32, t.str]),
    t.tuple([t.str, t.i32]),
    t.option(t.i32),
    t.cap(t.str, 16),
    t.cap(t.str, 17),
    t.fn([], t.i32),
    t.fn([], t.i32, true),
    t.fn([t.i32], t.i32),
    t.fn([t.i32], t.unit),
    t.cell(t.i32, "read", "solid-signal"),
    t.cell(t.i32, "write", "solid-signal"),
    t.cell(t.i32, "read", "solid-memo"),
    t.task(t.i32),
    t.param(def(0)),
    t.param(def(1)),
    t.sum(sumId(0)),
    t.sum(sumId(1)),
    t.unitref(unitId(0)),
    t.unitref(unitId(1)),
    t.instance(),
    t.unitdata(unitId(0)),
    t.unitdata(unitId(1)),
    literals(t, "a"),
    literals(t, "1"),
    literals(t, 1),
    literals(t, true),
    literals(t, "true"),
    literals(t, false),
    literals(t, 0),
    t.newtypeOf(t.internNewtype("Px", t.f32, "px")),
    t.newtypeOf(t.internNewtype("Px", t.f32)),
    t.newtypeOf(t.internNewtype("Px", t.i32)),
    object(t, [field("x", t.i32)]),
    t.unionOf(t.internUnion("kind", [variant(t, "a"), variant(t, "b")])),
    ...[1, "1", true, "true"].map((tag) => t.unionOf(t.internUnion("kind", [variant(t, tag), variant(t, "b")]))),
  ];
  const first = make();
  expect(new Set(first).size).toBe(first.length);
  expect(make()).toEqual(first);
  expect(first.map((id) => t.intern(t.get(id)))).toEqual(first);
});

test("a homogeneous tuple is a fixed array however it is made", () => {
  const t = new TypeInterner();
  const pair = t.fixed(t.i32, 2);
  expect(t.tuple([t.i32, t.i32])).toBe(pair);
  expect(t.intern({ kind: "tuple", elems: [t.i32, t.i32] })).toBe(pair);
  const generic = t.tuple([t.param(def(0)), t.param(def(1))]);
  expect(t.substitute(generic, new Map([[def(0), t.i32], [def(1), t.i32]]))).toBe(pair);
  expect(t.intern({ kind: "fixed", elem: t.str, len: 0 })).toBe(t.tuple([]));
});

test("keys stay apart when all hashes collide", () => {
  const strings = new StringInterner();
  const sym = (text: string) => strings.intern(text);
  const table = new Interner<Words, TyId>({ ...wordOps, hash: () => 0 });
  const a = idOf<TyId>(1);
  const b = idOf<TyId>(2);
  const types: Ty[] = [
    { kind: "tuple", elems: [] },
    { kind: "tuple", elems: [a] },
    { kind: "tuple", elems: [a, b] },
    { kind: "tuple", elems: [b, a] },
    { kind: "fixed", elem: a, len: 2 },
    { kind: "fixed", elem: b, len: 1 },
    { kind: "array", elem: a },
    { kind: "option", inner: a, absent: "undefined" },
    { kind: "option", inner: a, absent: "null" },
    { kind: "task", result: a },
    { kind: "fn", params: [a], ret: b, async: false },
    { kind: "fn", params: [b], ret: a, async: false },
    { kind: "fn", params: [], ret: a, async: true },
    { kind: "int", bits: 32, signed: true },
    { kind: "int", bits: 32, signed: false },
    { kind: "float", bits: 32 },
  ];
  const ids = types.map((ty) => table.intern(tyWords(ty, sym)));
  expect(new Set(ids).size).toBe(types.length);
  expect(types.map((ty) => table.intern(tyWords(ty, sym)))).toEqual(ids);
});

test("numbers that the hash cannot tell apart are different types", () => {
  const t = new TypeInterner();
  expect(t.cap(t.str, 1)).not.toBe(t.cap(t.str, 2 ** 32 + 1));
  expect(literals(t, 1)).not.toBe(literals(t, 1.5));
});

test("interned keys do not alias the caller's array", () => {
  const t = new TypeInterner();
  const elems = [t.i32, t.str];
  const id = t.tuple(elems);
  elems.pop();
  expect(t.children(id)).toEqual([t.i32, t.str]);
  expect(t.tuple([t.i32, t.str])).toBe(id);
});

test("options normalise, also through intern", () => {
  const t = new TypeInterner();
  const some = t.option(t.str);
  expect(t.option(some)).toBe(some);
  expect(t.option(t.never)).toBe(t.unit);
  expect(t.option(t.unit)).toBe(t.unit);
  const raw: Ty = { kind: "option", inner: some, absent: "undefined" };
  expect(t.intern(raw)).toBe(some);
});

test("an option of each absent value has one nesting, with `undefined` outside", () => {
  const t = new TypeInterner();
  const nullable = t.option(t.str, "null");
  const both = t.option(nullable);
  expect(nullable).not.toBe(t.option(t.str));
  expect(t.option(nullable, "null")).toBe(nullable);
  expect(t.option(t.option(t.str), "null")).toBe(both);
  expect(t.option(both, "null")).toBe(both);
  expect(t.option(both)).toBe(both);
  expect(t.intern({ kind: "option", inner: t.option(t.str), absent: "null" })).toBe(both);
  expect(t.get(both)).toEqual({ kind: "option", inner: nullable, absent: "undefined" });
});

test("`null` and `undefined` alone take the absent value of an option that holds nothing else", () => {
  const t = new TypeInterner();
  expect(t.option(t.never, "null")).toBe(t.null);
  expect(t.option(t.null, "null")).toBe(t.null);
  expect(t.option(t.null)).toBe(t.option(t.unit, "null"));
  expect(t.get(t.option(t.null))).toEqual({ kind: "option", inner: t.null, absent: "undefined" });
});

test("an option of a type that is not known is not known", () => {
  const t = new TypeInterner();
  expect(t.option(t.error)).toBe(t.error);
  expect(t.option(t.error, "null")).toBe(t.error);
});

test("a substitution restores the nesting of the absent values", () => {
  const t = new TypeInterner();
  const open = t.option(t.param(def(0)), "null");
  const at = (arg: TyId): TyId => t.substitute(open, new Map([[def(0), arg]]));
  expect(at(t.str)).toBe(t.option(t.str, "null"));
  expect(at(t.option(t.str))).toBe(t.option(t.option(t.str, "null")));
  expect(at(t.option(t.str, "null"))).toBe(t.option(t.str, "null"));
  expect(at(t.unit)).toBe(t.option(t.null));
  expect(at(t.never)).toBe(t.null);
  const box = object(t, [optional("value", open)]);
  expect(t.fieldType(t.substitute(box, new Map([[def(0), t.option(t.i32)]])), "value")).toBe(t.option(t.option(t.i32, "null")));
});

test("invalid constructions are compiler bugs", () => {
  const t = new TypeInterner();
  const id = t.internShape([]);
  const bugs = [
    () => t.cap(t.i32, 4),
    () => t.cap(t.option(t.str), 4),
    () => t.cap(t.str, -1),
    () => t.fixed(t.i32, 1.5),
    () => t.internEnum([]),
    () => t.internEnum([Number.NaN]),
    () => t.internEnum([true, false]),
    () => t.internUnion("kind", [variant(t, true), variant(t, 1), variant(t, true, field("x", t.i32))]),
    () => t.internUnion("kind", [variant(t, 1), { ...variant(t, "2"), tag: 2 }]),
    () => t.internShape([field("a", t.i32), field("a", t.str)]),
    () => t.internUnion("kind", [variant(t, "a")]),
    () => t.internUnion("kind", [variant(t, "a"), { tag: "b", shape: id }]),
    () => t.internUnion("kind", [variant(t, "a"), variant(t, "b"), variant(t, "a", field("x", t.i32))]),
    () => t.internUnion("kind", [variant(t, "a"), { ...variant(t, "b"), tag: "c" }]),
    () => t.internUnion("kind", [variant(t, "a"), { tag: "b", shape: t.internShape([field("kind", t.str)]) }]),
    () => expectKind(t.get(t.i32), "str"),
  ];
  for (const run of bugs) expect(run).toThrow(CompilerBug);
});

test("a shape is its set of fields", () => {
  const t = new TypeInterner();
  const ab = t.internShape([field("b", t.i32), field("a", t.str)]);
  expect(t.internShape([field("a", t.str), field("b", t.i32)])).toBe(ab);
  expect(t.shape(ab).fields.map((f) => f.name)).toEqual(["a", "b"]);
  expect(t.shape(ab).declOrder).toEqual(["b", "a"]);
  const others = [
    t.internShape([field("a", t.str)]),
    t.internShape([field("a", t.str), field("b", t.u32)]),
    t.internShape([field("a", t.str), optional("b", t.i32)]),
    t.internShape([field("a", t.str), field("b", t.option(t.i32))]),
    t.internShape([field("a", t.str), field("b", t.i32, { readonly: true })]),
    t.internShape([field("a", t.str), field("c", t.i32)]),
  ];
  expect(new Set([ab, ...others]).size).toBe(others.length + 1);
});

test("an optional field does not store undefined twice", () => {
  const t = new TypeInterner();
  const plain = t.internShape([optional("a", t.str)]);
  expect(t.internShape([optional("a", t.option(t.str))])).toBe(plain);
  expect(t.fieldOf(plain, "a")?.ty).toBe(t.str);
  expect(t.fieldType(t.object(plain), "a")).toBe(t.option(t.str));
});

test("names and origins accumulate in first-seen order", () => {
  const t = new TypeInterner();
  const span = (n: number) => Span.of(idOf<FileId>(0), n, n + 1);
  const id = t.internShape([field("x", t.i32)], { origin: span(1) });
  const kept = t.shape(id);
  t.internShape([field("x", t.i32)], { name: "Point", origin: span(5) });
  t.addShapeName(id, "Vec");
  t.addShapeName(id, "Point");
  expect(kept.names).toEqual(["Point", "Vec"]);
  expect(kept.origin.map((s) => s.start)).toEqual([1, 5]);
  const e = t.internEnum(["a", "b"], "Mode");
  t.addEnumName(e, "Kind");
  expect(t.enumDef(e).names).toEqual(["Mode", "Kind"]);
  const u = t.internUnion("kind", [variant(t, "a"), variant(t, "b")], "Node");
  t.addUnionName(u, "Tree");
  expect(t.unionDef(u).names).toEqual(["Node", "Tree"]);
});

test("an origin is recorded once", () => {
  const t = new TypeInterner();
  const origin = Span.of(idOf<FileId>(0), 1, 2);
  const box = t.object(t.internShape([field("value", t.param(def(0)))], { origin }));
  const instances = [1, 2, 3].map(() => t.substitute(box, new Map([[def(0), t.i32]])));
  expect(t.shape(shapeOf(t, instances[0] ?? box)).origin).toEqual([origin]);
});

test("a capacity applies to a parameter and keeps an error", () => {
  const t = new TypeInterner();
  const T = t.param(def(0));
  expect(t.cap(t.error, 4)).toBe(t.error);
  const capped = t.cap(T, 4);
  expect(t.substitute(capped, new Map([[def(0), t.str]]))).toBe(t.cap(t.str, 4));
  expect(() => t.substitute(capped, new Map([[def(0), t.i32]]))).toThrow(CompilerBug);
});

test("literal order is not part of an enum, the first order is kept", () => {
  const t = new TypeInterner();
  const e = t.internEnum(["right", 10, "left", 9, "left"]);
  expect(t.internEnum([9, 10, "left", "right"])).toBe(e);
  expect(t.enumDef(e).variants).toEqual(["right", 10, "left", 9]);
  expect(t.internEnum([0])).toBe(t.internEnum([-0]));
  const mixed = t.internEnum(["true", 1, true, "1", false]);
  expect(t.internEnum([false, "1", "true", true, 1])).toBe(mixed);
  expect(t.enumDef(mixed).variants).toEqual(["true", 1, true, "1", false]);
});

test("literal values have one total order", () => {
  const sorted = [false, true, -1, 0, 2, 10, "", "-1", "10", "2", "B", "a", "false"];
  for (let shift = 0; shift < sorted.length; shift++) {
    const rotated = [...sorted.slice(shift), ...sorted.slice(0, shift)];
    expect(sortLiterals([...rotated, ...sorted])).toEqual(sorted);
    expect(sortLiterals(rotated.reverse())).toEqual(sorted);
  }
  for (const a of sorted) for (const b of sorted) expect(Math.sign(compareLiterals(a, b))).toBe(Math.sign(sorted.indexOf(a) - sorted.indexOf(b)));
});

test("variant order is not part of a union", () => {
  const t = new TypeInterner();
  const a = variant(t, "a", field("x", t.i32));
  const b = variant(t, "b");
  const u = t.internUnion("kind", [b, a]);
  expect(t.internUnion("kind", [a, b])).toBe(u);
  expect(t.internUnion("kind", [a, b, a])).toBe(u);
  expect(t.unionDef(u).variants.map((v) => v.tag)).toEqual(["b", "a"]);
  expect(t.internUnion("kind", [variant(t, "a"), b])).not.toBe(u);
  const ok = variant(t, true, field("value", t.i32));
  const failed = variant(t, false);
  const result = t.internUnion("kind", [ok, failed]);
  expect(t.internUnion("kind", [failed, ok])).toBe(result);
  expect(t.unionDef(result).variants.map((v) => v.tag)).toEqual([true, false]);
  expect(t.internUnion("kind", [variant(t, 0), failed])).toBe(t.internUnion("kind", [failed, { ...variant(t, 0), tag: -0 }]));
});

test("a union has the variant order of its earliest declaration", () => {
  const places: readonly (readonly [readonly string[], number | undefined])[] = [
    [["c", "b", "a"], undefined],
    [["b", "a", "c"], 20],
    [["a", "b", "c"], 10],
    [["a", "c", "b"], 30],
  ];
  for (let shift = 0; shift < places.length; shift++) {
    const t = new TypeInterner();
    const ids = [...places.slice(shift), ...places.slice(0, shift)].map(([tags, at]) =>
      t.internUnion("kind", tags.map((tag) => variant(t, tag)), undefined, at),
    );
    const [id] = ids;
    if (id === undefined) throw new Error("no union");
    expect(new Set(ids).size).toBe(1);
    expect(t.unionDef(id).variants.map((v) => v.tag)).toEqual(["a", "b", "c"]);
  }
});

test("newtypes are keyed by name, base and unit", () => {
  const t = new TypeInterner();
  const id = t.internNewtype("ItemId", t.i32);
  expect(t.internNewtype("ItemId", t.i32)).toBe(id);
  expect(t.newtype(id)).toEqual({ id, name: "ItemId", base: t.i32 });
  const ms = t.internNewtype("Ms", t.i32, "ms");
  expect(t.newtype(ms).unit).toBe("ms");
});

test("recursive shapes are reserved, used, then defined", () => {
  const t = new TypeInterner();
  const id = t.reserveShape(decl("Node"));
  const self = t.object(id);
  const list = t.array(self);
  expect(t.isShapeDefined(id)).toBe(false);
  expect(t.shapeNames(id)).toEqual(["Node"]);
  expect(() => t.shape(id)).toThrow("Node is reserved");
  // The arguments of the declaration say which parameters the fields can have.
  expect(t.containsParam(list)).toBe(false);
  t.defineShape(id, [field("value", t.i32), field("children", list)]);
  expect(t.shape(id).decl).toEqual(decl("Node"));
  expect(t.shape(id).declOrder).toEqual(["value", "children"]);
  expect(t.fieldType(self, "children")).toBe(list);
  expect(() => t.defineShape(id, [])).toThrow("already defined");
  expect(() => t.defineShape(t.internShape([]), [])).toThrow(CompilerBug);
});

test("recursive shapes are nominal", () => {
  const t = new TypeInterner();
  const make = (name: string) => recursive(t, name, (self) => [field("next", t.array(self))]);
  const a = make("A");
  expect(make("B")).not.toBe(a);
  // The same declaration is the same shape; another one of that name is not.
  expect(t.reserveShape(decl("A"))).toBe(shapeOf(t, a));
  expect(t.reserveShape(decl("A", [], 9))).not.toBe(shapeOf(t, a));
  expect(t.reserveShape(decl("A", [t.i32]))).not.toBe(shapeOf(t, a));
  const structural = t.internShape([field("next", t.array(a))]);
  expect(t.object(structural)).not.toBe(a);
  expect(t.shape(structural).decl).toBeUndefined();
});

test("the instances of two classes with the same fields have two types", () => {
  const t = new TypeInterner();
  const fields = [field("x", t.i32)];
  const a = instance(t, classDecl("A", [], 1), fields);
  const b = instance(t, classDecl("B", [], 2), fields);
  const again = instance(t, classDecl("A", [], 3), fields);
  expect(new Set([a, b, again, object(t, fields)]).size).toBe(4);
  expect(t.object(t.reserveShape(classDecl("A", [], 1)))).toBe(a);
  // A class and an alias that start at one place are two declarations.
  expect(t.reserveShape(decl("A", [], 1))).not.toBe(shapeOf(t, a));
});

test("the facts of a class: its name, its private names, its declaration", () => {
  const t = new TypeInterner();
  const fields = [field("x", t.i32), field("#x", t.str)];
  const named = shapeOf(t, instance(t, classDecl("A"), fields));
  const anonymous = shapeOf(t, instance(t, { ...classDecl("(anonymous class)", [], 1), kind: "anonymous-class" }, fields));
  const declared = shapeOf(t, recursive(t, "Node", () => fields));
  const structural = t.internShape(fields);
  const all = [named, anonymous, declared, structural];
  expect(all.map((id) => t.isClass(id))).toEqual([true, true, false, false]);
  expect(all.map((id) => t.className(id))).toEqual(["A", null, null, null]);
  // In a record the name is that of a property.
  expect(all.map((id) => t.isPrivate(id, "#x"))).toEqual([true, true, false, false]);
  expect(all.map((id) => t.isPrivate(id, "x"))).toEqual([false, false, false, false]);
  expect(all.map((id) => t.properties(id).map(({ name }) => name))).toEqual([["x"], ["x"], ["#x", "x"], ["#x", "x"]]);
  const box = (arg: TyId): ShapeId => t.reserveShape(classDecl("Box", [arg], 2));
  expect(t.isSameDeclaration(box(t.i32), box(t.str))).toBe(true);
  expect(t.isSameDeclaration(box(t.i32), named)).toBe(false);
  expect(t.isSameDeclaration(structural, structural)).toBe(false);
});

test("the fields of a reserved shape are completed when they are asked for", () => {
  const t = new TypeInterner();
  let runs = 0;
  const id = t.reserveShape(classDecl("A"), () => {
    runs += 1;
    t.defineShape(id, [field("x", t.i32)]);
  });
  expect(t.containsParam(t.array(t.object(id)))).toBe(false);
  expect(runs).toBe(0);
  expect(t.fieldType(t.object(id), "x")).toBe(t.i32);
  expect(t.shape(id).fields.length).toBe(1);
  expect(runs).toBe(1);
  const open = t.reserveShape(classDecl("B"), () => {});
  expect(() => t.shape(open)).toThrow(CompilerBug);
});

test("a recursive union goes through a reserved member", () => {
  const t = new TypeInterner();
  const branch = t.reserveShape(decl("Branch"));
  const tree = t.unionOf(t.internUnion("kind", [variant(t, "leaf"), { tag: "branch", shape: branch }], "Tree"));
  t.defineShape(branch, [field("kind", literals(t, "branch")), field("left", tree), field("right", tree)]);
  expect([...t.reachable(tree)].filter((id) => id === tree)).toHaveLength(1);
});

test("member and element queries", () => {
  const t = new TypeInterner();
  const o = object(t, [field("x", t.i32)]);
  expect(t.fieldType(o, "x")).toBe(t.i32);
  expect(t.fieldType(o, "toString")).toBeUndefined();
  expect(t.fieldType(t.str, "x")).toBeUndefined();
  expect(t.fieldOf(shapeOf(t, o), "y")).toBeUndefined();
  const xs = t.array(t.str);
  expect([xs, t.fixed(t.str, 3), t.cap(xs, 4)].map((id) => t.elementType(id))).toEqual([t.str, t.str, t.str]);
  expect([t.str, t.cap(t.str, 4), t.tuple([t.str, t.i32])].map((id) => t.elementType(id))).toEqual([undefined, undefined, undefined]);
});

test("walk visits each type once, a type before its parts", () => {
  const t = new TypeInterner();
  const o = object(t, [field("a", t.str), optional("b", t.i32)]);
  const f = t.fn([o, t.i32], o);
  const seen: TyId[] = [];
  t.walk(f, (id, ty) => {
    expect(t.get(id)).toBe(ty);
    seen.push(id);
  });
  expect(seen).toEqual([f, o, t.str, t.option(t.i32), t.i32]);
});

test("substitution rebuilds only what mentions a parameter", () => {
  const t = new TypeInterner();
  const [T, U] = [t.param(def(0)), t.param(def(1))];
  const box = object(t, [field("value", T), optional("next", T), field("id", t.i32)], "Box");
  const generic = t.fn([t.array(T), t.cap(t.array(U), 4)], t.option(t.tuple([box, t.fixed(T, 2)])));
  expect(t.containsParam(generic)).toBe(true);
  const box2 = object(t, [field("value", t.str), optional("next", t.str), field("id", t.i32)]);
  const expected = t.fn([t.array(t.str), t.cap(t.array(t.i32), 4)], t.option(t.tuple([box2, t.fixed(t.str, 2)])));
  const mapping = new Map([[def(0), t.str], [def(1), t.i32]]);
  expect(t.substitute(generic, mapping)).toBe(expected);
  expect(t.containsParam(expected)).toBe(false);
  expect(t.shape(shapeOf(t, box2)).names).toEqual([]);
  expect(t.substitute(expected, mapping)).toBe(expected);
  expect(t.substitute(generic, new Map())).toBe(generic);
});

test("substitution keeps field order and normalises", () => {
  const t = new TypeInterner();
  const T = t.param(def(0));
  const pair = object(t, [field("z", T), optional("a", T)]);
  const done = t.substitute(pair, new Map([[def(0), t.option(t.i32)]]));
  expect(t.shape(shapeOf(t, done)).declOrder).toEqual(["z", "a"]);
  expect(t.fieldOf(shapeOf(t, done), "a")?.ty).toBe(t.i32);
  expect(t.substitute(t.option(T), new Map([[def(0), t.option(t.i32)]]))).toBe(t.option(t.i32));
});

test("substitution is simultaneous and may leave parameters", () => {
  const t = new TypeInterner();
  const [T, U, V] = [t.param(def(0)), t.param(def(1)), t.param(def(2))];
  const swapped = t.substitute(t.tuple([T, U, V]), new Map([[def(0), U], [def(1), T]]));
  expect(swapped).toBe(t.tuple([U, T, V]));
});

test("substitution reaches unions, newtypes, cells and tasks", () => {
  const t = new TypeInterner();
  const build = (x: TyId) =>
    t.tuple([
      t.unionOf(t.internUnion("kind", [variant(t, "some", field("value", x)), variant(t, "none")])),
      t.newtypeOf(t.internNewtype("Tagged", x)),
      t.cell(x, "readwrite", "vue-ref"),
      t.task(x),
    ]);
  expect(t.substitute(build(t.param(def(0))), new Map([[def(0), t.bool]]))).toBe(build(t.bool));
});

test("a recursive shape without parameters passes through a substitution", () => {
  const t = new TypeInterner();
  const T = t.param(def(0));
  const mapping = new Map([[def(0), t.i32]]);
  const plain = recursive(t, "Plain", (self) => [field("children", t.array(self))]);
  expect(t.substitute(t.tuple([plain, T]), mapping)).toBe(t.tuple([plain, t.i32]));
  expect(() => recursive(t, "List", (self) => [field("head", T), optional("tail", self)])).toThrow("nominal shape List");
});

test("an instance of a generic recursive shape is found by declaration and arguments", () => {
  for (const order of ["direct first", "substituted first"]) {
    const t = new TypeInterner();
    const T = t.param(def(0));
    const fields = (arg: TyId) => (self: TyId) => [field("head", arg), optional("tail", self), field("rest", t.array(self))];
    const generic = recursive(t, "List", fields(T), [T]);
    const direct = () => {
      const id = t.reserveShape(decl("List", [t.i32]));
      if (!t.isShapeDefined(id)) t.defineShape(id, fields(t.i32)(t.object(id)));
      return t.object(id);
    };
    const early = order === "direct first" ? direct() : undefined;
    const instance = t.substitute(generic, new Map([[def(0), t.i32]]));
    expect(instance).toBe(early ?? direct());
    expect(t.fieldType(instance, "tail")).toBe(t.option(instance));
    expect(t.fieldType(instance, "rest")).toBe(t.array(instance));
    expect(t.containsParam(instance)).toBe(false);
    expect(t.substitute(generic, new Map([[def(0), t.str]]))).not.toBe(instance);
    expect(t.substitute(generic, new Map([[def(1), t.str]]))).toBe(generic);
  }
});

test("an argument that no field uses is part of the instance", () => {
  const t = new TypeInterner();
  const T = t.param(def(0));
  const node = (arg: TyId) => recursive(t, "Node", (self) => [optional("next", self)], [arg]);
  const generic = node(T);
  expect(t.containsParam(generic)).toBe(true);
  expect(t.substitute(generic, new Map([[def(0), t.i32]]))).toBe(t.object(t.reserveShape(decl("Node", [t.i32]))));
});

test("a recursive shape may be an argument of a generic one inside itself", () => {
  const t = new TypeInterner();
  const T = t.param(def(0));
  const outer = t.reserveShape(decl("Outer", [T]));
  const list = recursive(t, "List", (self) => [field("head", t.object(outer)), optional("tail", self)], [t.object(outer)]);
  t.defineShape(outer, [field("value", T), field("items", list)]);
  const done = t.substitute(t.object(outer), new Map([[def(0), t.str]]));
  const items = t.fieldType(done, "items") ?? t.error;
  expect(t.fieldType(items, "head")).toBe(done);
  expect(t.containsParam(done)).toBe(false);
});

test("two instances that become one may mention each other", () => {
  const t = new TypeInterner();
  const [T, U] = [t.param(def(0)), t.param(def(1))];
  const [a, b] = [t.reserveShape(decl("Swap", [T, U])), t.reserveShape(decl("Swap", [U, T]))];
  t.defineShape(a, [field("x", T), field("y", U), optional("next", t.object(b))]);
  t.defineShape(b, [field("x", U), field("y", T), optional("next", t.object(a))]);
  const one = t.substitute(t.object(a), new Map([[def(0), t.i32], [def(1), t.i32]]));
  expect(t.substitute(t.object(b), new Map([[def(0), t.i32], [def(1), t.i32]]))).toBe(one);
  expect(t.fieldType(one, "next")).toBe(t.option(one));
});

test("a generic recursive union is instantiated through its reserved member", () => {
  const t = new TypeInterner();
  const T = t.param(def(0));
  const build = (arg: TyId) => {
    const branch = t.reserveShape(decl("Branch", [arg]));
    const leaf = variant(t, "leaf", field("value", arg));
    const tree = t.unionOf(t.internUnion("kind", [leaf, { tag: "branch", shape: branch }]));
    if (!t.isShapeDefined(branch)) t.defineShape(branch, [field("kind", literals(t, "branch")), field("left", tree)]);
    return tree;
  };
  const instance = t.substitute(build(T), new Map([[def(0), t.i32]]));
  expect(instance).toBe(build(t.i32));
});

test("the kinds of MIR are leaves that a substitution leaves alone", () => {
  const t = new TypeInterner();
  const mapping = new Map([[def(0), t.i32]]);
  for (const leaf of [t.sum(sumId(0)), t.unitref(unitId(0)), t.instance(), t.unitdata(unitId(0))]) {
    expect(isMirOnlyKind(t.get(leaf).kind)).toBe(true);
    expect(t.children(leaf)).toEqual([]);
    expect(t.containsParam(leaf)).toBe(false);
    expect(t.substitute(leaf, mapping)).toBe(leaf);
    const holder = t.tuple([leaf, t.param(def(0))]);
    expect(t.substitute(holder, mapping)).toBe(t.tuple([leaf, t.i32]));
    expect([...t.reachable(t.array(leaf))]).toEqual([t.array(leaf), leaf]);
    expect(t.get(t.option(leaf))).toEqual({ kind: "option", inner: leaf, absent: "undefined" });
  }
});

test("type guards", () => {
  const t = new TypeInterner();
  expect([t.i32, t.usize, t.f32, t.bool].map((id) => isInteger(t.get(id)))).toEqual([true, true, false, false]);
  expect([t.i32, t.usize, t.f32, t.bool].map((id) => isNumeric(t.get(id)))).toEqual([true, true, true, false]);
  expect([t.view, t.noderef, t.task(t.unit)].map((id) => isNonData(t.get(id)))).toEqual([true, false, true]);
  expect(isKind(t.get(t.str), "str")).toBe(true);
  expect([t.unitdata(unitId(0)), t.unitref(unitId(0)), t.instance()].map((id) => isPlaceOnly(t.get(id)))).toEqual([true, false, false]);
  expect([t.i32, t.view, t.noderef, t.error].map((id) => isMirOnlyKind(t.get(id).kind))).toEqual([false, false, false, false]);
});
