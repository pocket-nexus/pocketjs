// Objects that cross a call: the modes of parameters, functions that return places, what a
// function keeps, captured variables, and the targets of writes.

import { describe, expect, test } from "bun:test";
import { analyse } from "./alias-kit.ts";

const TYPES = "interface Point { x: i32; y: i32 } interface Unit { name: string; at: Point; next?: Point } class Tally { total: i32 = 0; add(n: i32): Tally { this.total += n; return this; } } ";

/** The first line of the source is line 1. */
function program(...lines: readonly string[]): ReturnType<typeof analyse> {
  return analyse(TYPES + lines.join("\n"));
}

describe("parameters", () => {
  test("a parameter is mut when the body writes through it, also by way of a call", () => {
    const a = program(
      "function move(p: Point): void { p.x += 1; }",
      "function twice(u: Unit, n: i32): void { move(u.at); move(u.at); }",
      "function read(u: Unit): i32 { return u.at.x; }",
      'export function main(): i32 { const u: Unit = { name: "", at: { x: 1, y: 1 } }; twice(u, 1); return read(u); }',
    );
    expect(a.errors).toEqual([]);
    expect([a.params("move"), a.params("twice"), a.params("read")]).toEqual([["mut"], ["mut", "value"], ["value"]]);
    expect([a.args("twice(u, 1)"), a.args("read(u)")]).toEqual([["mut value"], ["value"]]);
  });

  test("the parameters of a recursive function", () => {
    const a = program("function fill(list: i32[], n: i32): void { if (n > 0) { list.push(n); fill(list, n - 1); } }", "export function main(): i32 { const list: i32[] = []; fill(list, 3); return list.length; }");
    expect(a.errors).toEqual([]);
    expect(a.params("fill")).toEqual(["mut", "value"]);
  });

  test("an argument that the callee writes goes through the alias that names it", () => {
    const a = program("function move(p: Point): void { p.x += 1; }", "export function main(list: Unit[]): void { for (const unit of list) { const at = unit.at; move(at); } }");
    expect(a.errors).toEqual([]);
    expect([a.local("unit"), a.local("at")]).toEqual(["alias mut", "alias mut"]);
  });

  test("an absent argument is filled by the default", () => {
    const a = program("function add(n: i32, into?: i32[]): i32[] { into ??= []; into.push(n); return into; }", "export function main(): i32 { const own: i32[] = [1]; add(2, own); return own.length + add(3).length; }");
    expect(a.errors).toEqual([]);
    expect(a.params("add")).toEqual(["value", "mut"]);
  });

  test("the variable of a mut parameter is assigned", () => {
    const a = program("export function main(list: i32[]): i32 {", "list = [];", "list.push(1);", "return list.length; }");
    expect(a.errors).toEqual(["MT7030 2: list = [] | 3: list.push(1)"]);
    const read = program("export function main(list: i32[]): i32 {", "list = [];", "return list.length; }");
    expect(read.errors).toEqual([]);
    expect(read.params("main")).toEqual(["value"]);
  });

  test("two arguments overlap and one is written", () => {
    const append = "function append(into: i32[], from: readonly i32[]): void { for (const n of from) into.push(n); }";
    const a = program(append, "export function main(list: i32[]): void {", "append(list, list); }");
    expect(a.errors).toEqual(["MT7030 3: append(list, list) | 3: list"]);
    expect(program(append, "export function main(list: i32[], other: i32[]): void {", "append(list, other); }").errors).toEqual([]);
  });

  test("the callee writes a module-level object that is also an argument", () => {
    const a = program("const state: { at: Point; hits: i32 } = { at: { x: 1, y: 1 }, hits: 0 };", "function hit(p: Point): i32 { state.at.x += 1; return p.x; }", "export function main(): i32 {", "return hit(state.at); }");
    expect(a.errors).toEqual([expect.stringMatching(/^MT7030 4: hit\(state.at\)/)]);
    expect(program("const state: { at: Point; hits: i32 } = { at: { x: 1, y: 1 }, hits: 0 };", "function hit(p: Point): i32 { state.hits += 1; return p.x; }", "export function main(): i32 { return hit(state.at); }").errors).toEqual([]);
  });
});

describe("place functions", () => {
  const main = (...lines: readonly string[]): string => `export function main(list: Unit[], i: i32): i32 {\n${lines.join("\n")}\nreturn 0; }`;

  test("the steps of a returned place", () => {
    const a = program(
      "const table: Unit[] = [];",
      "function whole(p: Point): Point { return p; }",
      "function at(list: Unit[], i: i32): Point { return list[i]!.at; }",
      "function find(list: Unit[], x: i32): Unit | undefined { return list.find((u) => u.at.x === x); }",
      "function search(list: Unit[], x: i32): Unit | undefined { for (const u of list) if (u.at.x === x) return u; return undefined; }",
      "function next(u: Unit): Point | undefined { return u.next; }",
      "function kept(i: i32): Unit { return table[i]!; }",
      "function through(list: Unit[]): Point { return whole(at(list, 1)); }",
      main("whole(list[0]!.at).x = at(list, 1).x + (find(list, 1)?.at.x ?? 0) + (search(list, 1)?.at.x ?? 0) + (next(list[0]!)?.x ?? 0) + kept(0).at.x + through(list).x;"),
    );
    expect(a.errors).toEqual([]);
    expect(["whole", "at", "find", "search", "next", "kept", "through"].map((name) => a.result(name))).toEqual(["param 0", "param 0[].at", "param 0[]?", "param 0[]?", "param 0.next!?", "table[]", "param 0[].at"]);
  });

  test("the payload of an option is a step only where an option is stored", () => {
    const a = program(
      "function found(list: Unit[], x: i32): Unit | undefined { const u = list.find((one) => one.at.x === x); if (u !== undefined) u.at.y += 1; return u; }",
      "function atOf(list: Unit[], i: i32): Point | undefined { const v = list[i]; return v?.at; }",
      "function again(list: Unit[]): Unit | undefined { const w = found(list, 1); return w; }",
      "function stored(u: Unit): Point | undefined { const n = u.next; return n; }",
      "function given(p: Point | undefined): Point | undefined { return p; }",
      "function first(list: Point[]): Point | undefined { return given(list[0]); }",
      "function own(u: Unit): Point | undefined { return given(u.next); }",
      main("i = (atOf(list, 1)?.x ?? 0) + (again(list)?.at.x ?? 0) + (stored(list[0]!)?.x ?? 0) + (first([])?.x ?? 0) + (own(list[0]!)?.x ?? 0);"),
    );
    expect(a.errors).toEqual([]);
    expect(["found", "atOf", "again", "stored", "given", "first", "own"].map((name) => a.result(name))).toEqual(["param 0[]?", "param 0[].at?", "param 0[]?", "param 0.next!?", "param 0!?", "param 0[]?", "param 0.next!?"]);
  });

  test("other results are values", () => {
    const a = program(
      "function choose(a: Point, b: Point): Point { return a.x > b.x ? a : b; }",
      "function mixed(list: Point[]): Point { return list.length > 0 ? list[0]! : { x: 0, y: 0 }; }",
      "function make(): Point { return { x: 0, y: 0 }; }",
      main("i = choose(list[0]!.at, list[1]!.at).x + mixed([]).x + make().x;"),
    );
    expect(a.errors).toEqual([]);
    expect(["choose", "mixed", "make"].map((name) => a.result(name))).toEqual(["value", "value", "value"]);
  });

  test("a local that holds the result names the place", () => {
    const get = "function get(list: Unit[], i: i32): Unit { return list[i]!; }";
    const a = program(get, main("const unit = get(list, 1);", "unit.at.x = 5;", "i = list[1]!.at.x;"));
    expect(a.errors).toEqual([]);
    expect(a.local("unit")).toBe("alias mut");
    expect(a.params("get")).toEqual(["value", "value"]);
    const moved = program(get, main("const unit = get(list, 1);", "list.shift();", "unit.at.x = 5;"));
    expect(moved.errors).toEqual(["MT7030 4: list.shift() | 3: unit = get(list, 1)"]);
  });

  test("the index of the result is the one of the argument", () => {
    const a = program("function get(list: Unit[], i: i32): Unit { return list[i]!; }", main("const held = get(list, 0);", 'list[1] = { name: "", at: { x: 0, y: 0 } };', "held.at.x = 5;"));
    expect(a.errors).toEqual([]);
  });

  test("a function that returns a stored function gives a value", () => {
    const types = "interface H { f: () => i32 } let h: H = { f: () => 4 };";
    const a = program(types, "function pick(): () => i32 { const f = h.f; return f; }", "export function main(): i32 { return pick()(); }");
    expect([a.errors, a.result("pick"), a.local("f")]).toEqual([[], "value", "owned"]);
  });

  test("a chain of methods that return this", () => {
    const a = program("export function main(): i32 { const t = new Tally(); t.add(1).add(2); const other = new Tally().add(3); other.add(4); return t.total + other.total; }");
    expect(a.errors).toEqual([]);
    expect([a.result("Tally.add"), a.local("t"), a.local("other")]).toEqual(["param 0", "owned", "owned"]);
  });

  test("a result that can be one of two objects is written", () => {
    const larger = "function larger(a: Point, b: Point): Point { return a.x > b.x ? a : b; }";
    const a = program(larger, "export function main(a: Point, b: Point): i32 {", "larger(a, b).x = 0;", "return a.x + b.x; }");
    expect(a.errors).toEqual(["MT7031 3: larger(a, b).x = 0 | 3: larger(a, b)"]);
  });
});

describe("what a function keeps", () => {
  const KEEP = "const kept: Point[] = []; function keep(p: Point): void { kept.push(p); }";

  test("the argument is stored in another argument", () => {
    const add = "function add(list: Point[], p: Point): void { list.push(p); }";
    const a = program(add, "export function main(list: Point[]): i32 { const p: Point = { x: 1, y: 1 };", "add(list, p);", "p.x = 2;", "return list.length; }");
    expect(a.errors).toEqual(["MT7030 4: p.x = 2 | 3: add(list, p)"]);
    expect(program(add, "export function main(list: Point[]): i32 { const p: Point = { x: 1, y: 1 }; add(list, p); return p.x; }").errors).toEqual([]);
  });

  test("the argument is kept by the module and written there", () => {
    const a = program(KEEP, "function move(): void { for (const p of kept) p.x += 1; }", "export function main(): i32 { const p: Point = { x: 1, y: 1 };", "keep(p);", "move();", "return p.x; }");
    expect(a.errors).toEqual(["MT7030 5: move() | 4: keep(p)"]);
  });

  test("the writes of each function count, not those of the program", () => {
    const a = program(KEEP, "function move(): void { for (const p of kept) p.x += 1; }", "export function main(): i32 { const p: Point = { x: 1, y: 1 };", "keep(p);", "const x = p.x;", "move();", "return x; }");
    expect(a.errors).toEqual([]);
  });

  test("two exports share an object through the module", () => {
    const a = program("const state: { list: Point[]; selected?: Point } = { list: [{ x: 1, y: 1 }] };", "export function select(): void { state.selected = state.list[0]; }", "export function move(): void {", "state.list[0]!.x += 1; }");
    expect(a.errors).toEqual(["MT7030 4: state.list[0]!.x += 1 | 2: state.selected = state.list[0]"]);
  });

  test("the callee writes an object through what it has made of it", () => {
    const wrap = 'function wrap(at: Point): Unit { const unit: Unit = { name: "", at }; unit.at.x += 1; return unit; }';
    expect(program(wrap, "export function main(): i32 { return wrap({ x: 1, y: 1 }).at.x; }").errors).toEqual([]);
    const a = program(wrap, "export function main(): i32 { const at: Point = { x: 1, y: 1 };", "const unit = wrap(at);", "return at.x + unit.at.x; }");
    expect(a.errors).toEqual(["MT7030 3: wrap(at) | 3: at"]);
  });

  test("a constructor fills the array it was given", () => {
    const scene = "class Scene { points: Point[]; constructor(points: Point[]) { this.points = points; this.points.push({ x: 0, y: 0 }); } }";
    const a = program(scene, "export function main(): i32 { const points: Point[] = []; const scene = new Scene(points); return points.length + scene.points.length; }");
    expect(a.errors).toEqual([]);
    expect(a.args("new Scene(points)")).toEqual(["mut"]);
  });

  test("the callee takes the object that a local of the caller names", () => {
    const take = "const state: { at: Point; old: Point[] } = { at: { x: 1, y: 1 }, old: [] }; function renew(): void { state.old.push(state.at); state.at = { x: 0, y: 0 }; }";
    const a = program(take, "export function main(): i32 { const at = state.at;", "renew();", "at.x = 5;", "return state.old[0]!.x; }");
    expect(a.errors).toEqual([expect.stringMatching(/^MT7030 [34]: /)]);
    expect(program(take, "export function main(): i32 { const at = state.at; renew(); return at.x; }").errors).toEqual([]);
  });
});

describe("closures", () => {
  test("a local function writes a captured object", () => {
    const a = program("export function main(): i32 { const p: Point = { x: 1, y: 1 }; let n: i32 = 0; const move = (by: i32): void => { p.x += by; n += p.y; }; move(1); return p.x + n; }");
    expect(a.errors).toEqual([]);
    expect([a.capture("move", "p"), a.capture("move", "n")]).toEqual(["mut", "mut"]);
  });

  test("a captured variable is only read", () => {
    const a = program("export function main(): i32 { const p: Point = { x: 1, y: 1 }; const sum = (by: i32): i32 => p.x + by; return sum(1); }");
    expect(a.capture("sum", "p")).toBe("value");
  });

  test("a local function writes an object that is stored", () => {
    const a = program("export function main(list: Point[]): i32 { const p: Point = { x: 1, y: 1 }; const move = (): void => { p.x += 1; };", "list.push(p);", "move();", "return list.length; }");
    expect(a.errors).toEqual(["MT7030 3: move() | 2: p"]);
  });

  test("a callback writes the array that the caller of the callback reads", () => {
    const each = "function each(list: readonly i32[], run: (n: i32) => void): void { for (const n of list) run(n); }";
    const a = program(each, "export function main(list: i32[], sum: i32[]): void {", "each(list, (n) => { list.push(n); }); }");
    expect(a.errors).toEqual([expect.stringMatching(/^MT7030 3: each\(list/)]);
    expect(program(each, "export function main(list: i32[], sum: i32[]): void { each(list, (n) => { sum.push(n); }); }").errors).toEqual([]);
  });

  test("a function with state has one name at a time, or a binding alias", () => {
    const counter = "function counter(): () => i32 { let n: i32 = 0; return () => { n += 1; return n; }; }";
    const alias = program(counter, "export function main(): i32 { const next = counter(); const same = next; same(); return next(); }");
    expect(alias.errors).toEqual([]);
    expect(alias.local("same")).toBe("alias mut");
    const a = program(counter, "export function main(): i32 { const next = counter();", "const source: { next: () => i32 } = { next };", "next();", "return source.next(); }");
    expect(a.errors).toEqual(["MT7030 4: next() | 3: next"]);
  });

  test("a stored function that writes what it captured", () => {
    const a = program("function maker(): () => i32 { const p: Point = { x: 0, y: 0 }; const step = (): i32 => { p.x += 1; return p.x; }; return step; }", "export function main(): i32 { const run = maker(); return run() + run(); }");
    expect(a.errors).toEqual([]);
    expect(a.writesEnvironment("step")).toBe(true);
  });
});

describe("targets", () => {
  test("a written argument that is one of several objects", () => {
    const bump = "function bump(p: Point): void { p.x += 1; }";
    const a = program(bump, "export function main(flag: boolean, a: Point, b: Point): i32 {", "bump(flag ? a : b);", "return a.x + b.x; }");
    expect(a.errors).toEqual(["MT7031 3: flag ? a : b | 3: a"]);
    const nullish = program(bump, "export function main(u: Unit): i32 {", "bump(u.next ?? u.at);", "return u.at.x; }");
    expect(nullish.errors).toEqual(["MT7031 3: u.next ?? u.at | 3: u.next"]);
  });

  test("a choice between new objects, or one that is read", () => {
    const a = program("function bump(p: Point): i32 { p.x += 1; return p.x; } function read(p: Point): i32 { return p.x; }", "export function main(flag: boolean, a: Point, b: Point): i32 { return bump(flag ? { x: 1, y: 1 } : { x: 2, y: 2 }) + read(flag ? a : b); }");
    expect(a.errors).toEqual([]);
  });

  test("a new object is written in its temporary", () => {
    const a = program("function bump(p: Point): i32 { p.x += 1; return p.x; }", 'export function main(text: string): i32 { const parts = text.split(" ").reverse(); return bump({ x: 1, y: 1 }) + parts.length; }');
    expect(a.errors).toEqual([]);
  });

  test("a local that is the object of the caller or a new one", () => {
    const a = program("export function main(into?: i32[]): i32 { const out = into ?? [];", "out.push(1);", "return out.length; }");
    expect(a.errors).toEqual(["MT7030 2: out.push(1) | 1: into"]);
  });

  test("an argument of a type with more properties is written", () => {
    const named = "interface Named { name: string } function rename(n: Named): void { n.name = \"b\"; }";
    const a = program(named, 'export function main(u: Unit): string {', "rename(u);", "return u.name; }");
    expect(a.errors).toEqual(["MT7032 3: rename(u) | 3: u"]);
    const generic = program('interface Named { name: string } function rename<T extends Named>(n: T): void { n.name = "b"; }', "export function main(u: Unit): string { rename(u); return u.name; }");
    expect(generic.errors).toEqual([]);
  });
});

describe("optional parameters that are filled and returned", () => {
  const orNew = "function orNew(p?: Point): Point { p ??= { x: 5, y: 5 }; return p; }";

  test("the result is a second name where the argument can be present, and a value otherwise", () => {
    const write = program(orNew, "export function main(list: Point[]): i32 { const p = orNew(list[0]);", "p.x = 1;", "return list.length; }");
    expect(write.errors).toEqual(["MT7030 3: p.x = 1 | 2: orNew(list[0])"]);
    expect(program(orNew, "export function main(list: Point[]): i32 { return orNew(list[0]).x; }").errors).toEqual([]);
    const omitted = program(orNew, "export function main(): i32 { const made = orNew(); made.x = 1; return made.x; }");
    expect(omitted.errors).toEqual([]);
    expect(omitted.local("made")).toBe("owned");
  });

  test("the result is the place of an argument that is known to be present", () => {
    const a = program(orNew, "export function main(list: Point[]): i32 { const first = orNew(list[0]!); first.x = 1; return list.length; }");
    expect(a.errors).toEqual([]);
    expect(a.local("first")).toBe("alias mut");
  });
});

test("an argument with some members of a union is another value than the parameter", () => {
  const types = 'type Numbered = { kind: "a"; n: i32 } | { kind: "b"; n: i32 }; type Shape = Numbered | { kind: "c" }; function put(s: Numbered): void { if (s.kind === "a") s.n = 1; }';
  const a = program(types, "export function main(s: Shape): i32 { if (s.kind === \"c\") return 0;", "put(s);", "return s.n; }");
  expect(a.errors.map((text) => text.slice(0, 9))).toEqual(["MT7030 3:"]);
  expect(program(types, "export function main(s: Numbered): i32 { put(s); return s.n; }").errors).toEqual([]);
});

test("the analysis is deterministic", () => {
  const source = [
    "const kept: Point[] = []; function keep(p: Point): Point { kept.push(p); return p; }",
    "function swap(list: Point[], a: i32, b: i32): void { const held = list[a]!; list[a] = list[b]!; list[b] = held; }",
    "export function main(list: Point[]): i32 { swap(list, 0, 1); const p = keep(list[0]!); p.x = 1; list[1]!.y = 2; for (const q of kept) q.x += 1; return p.x; }",
  ];
  const [first, second] = [program(...source), program(...source)].map((a) => ({ diagnostics: a.aliases.diagnostics, locals: [...a.aliases.program.locals].map(({ id }) => a.aliases.facts.local(id)) }));
  expect(first?.diagnostics.length).toBeGreaterThan(0);
  expect(first).toEqual(second);
});

test("two names of a function share an array where one of its calls passes an element of it", () => {
  const a = analyse(`interface P { n: i32; m: i32 }
const ps: P[] = [{ n: 1, m: 1 }];
const qs: P[] = [{ n: 1, m: 1 }];
function add(p: P): void { for (const q of ps) p.n += q.m; }
function pass(p: P): void { add(p); }
function other(p: P): void { for (const q of ps) p.n += q.m; }
export function main(): void { pass(ps[0]!); other(qs[0]!); }`);
  expect(a.errors).toEqual([]);
  const { program, facts } = a.aliases;
  const shares = (fn: string): boolean => {
    const array = [...program.defs].find(({ name }) => name === "ps");
    const def = [...program.defs].find(({ name }) => name === fn);
    const param = def?.kind === "fn" ? def.params[0] : undefined;
    if (array === undefined || param === undefined) throw new Error(`no function ${fn}`);
    return facts.sharesArray({ kind: "local", local: param.local }, { kind: "global", def: array.id });
  };
  expect([shares("add"), shares("pass"), shares("other")]).toEqual([true, true, false]);
});
