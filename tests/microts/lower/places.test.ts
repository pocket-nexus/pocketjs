// The conventions for places: "mut" parameters, place functions, optional locations and
// locations with a run-time key. The first part states them for source programs; the second
// part uses `lower/` directly, to test one convention alone.

import { describe, expect, test } from "bun:test";
import { operandValue, type ParamAbi, target } from "../../../microts/compiler/lower/binding.ts";
import type { FnCx } from "../../../microts/compiler/lower/context.ts";
import { callFn } from "../../../microts/compiler/lower/invoke.ts";
import { type PlaceAbi, placeOfCall, resultAbi, returnPlace } from "../../../microts/compiler/lower/result.ts";
import type { Shared } from "../../../microts/compiler/lower/shared.ts";
import { keyedTarget, projectTarget, valueOf, withTarget } from "../../../microts/compiler/lower/targets.ts";
import { op, proj, rv } from "../../../microts/compiler/mir/construct.ts";
import type { DefId, LocalId, TyId } from "../../../microts/compiler/support/ids.ts";
import { compileCase, compileWith, expectMir } from "./kit.ts";

test("a parameter of option type the callee writes through is a flag and a place", () => {
  const { text, call } = compileCase(`
    interface V { x: i32 }
    function touch(v: V | undefined, n: i32): i32 { if (v !== undefined) v.x = n; return n; }
    export function absent(): i32 { return touch(undefined, 3); }
    export function present(): i32 { const v: V = { x: 1 }; touch(v, 7); return v.x; }
  `);
  expect(call("absent")).toBe("3");
  expect(call("present")).toBe("7");
  expectMir(
    text,
    `
    // CHECK: call @touch(false, read _{{[0-9]+}}, 3i32)
    // CHECK: call @touch(true, read _{{[0-9]+}}, 7i32)
    // CHECK: fn @touch(_0:vPresent: bool, _1:v: &mut V, _2:n: i32) -> i32
    `,
  );
});

const placeAbi = (shared: Shared, def: DefId): PlaceAbi => {
  const abi = resultAbi(shared, def, "direct");
  if (abi.kind !== "place") throw new Error("not a place function");
  return abi;
};

describe("from source", () => {
  test("a callee writes the object of its caller through a mut parameter", () => {
    const { call, text } = compileCase(`
      interface V { x: i32 }
      function grow(v: V): void { v.x = v.x + 5; }
      export function run(): i32 { const a: V = { x: 1 }; grow(a); grow(a); return a.x; }
    `);
    expect(call("run")).toBe("11");
    expectMir(text, `// CHECK: fn @grow(_0:v: &mut V) -> unit`);
  });

  test("a place function without an index returns nothing, and its caller writes the place", () => {
    const { call, text, fns } = compileCase(`
      interface V { x: i32 }
      interface E { pos: V; id: i32 }
      function pos(e: E): V { return e.pos; }
      export function run(): i32 {
        const e: E = { pos: { x: 1 }, id: 7 };
        pos(e).x = 5;
        const named = pos(e);
        named.x = named.x + 1;
        return e.pos.x;
      }
    `);
    expect(call("run")).toBe("6");
    expectMir(text, `// CHECK: :named: &mut V = {{.*}}.pos`);
    expect(fns("pos").length).toBe(1);
  });

  test("a place function that is used as a value has a value form too", () => {
    const { call, fns } = compileCase(`
      interface V { x: i32 }
      interface E { pos: V }
      function pos(e: E): V { return e.pos; }
      function other(e: E): V { return { x: 3 }; }
      export function run(pick: boolean): i32 {
        let f: (e: E) => V = other;
        if (pick) { f = pos; }
        const e: E = { pos: { x: 1 } };
        return f(e).x * 10 + pos(e).x;
      }
    `);
    expect(call("run", "true")).toBe("11");
    expect(call("run", "false")).toBe("31");
    expect(fns("pos").map(({ name }) => name).sort()).toEqual(["pos", "pos.value"]);
  });
});

/** `reach` takes a function inside `Table`, so it is no export of the output and its body is not lowered. */
const ROWS = `
  interface Row { v: i32; run: () => i32 }
  interface Table { rows: Row[]; n: i32 }
  function row(t: Table, i: i32): Row | undefined { return t.rows[i]; }
  function cell(t: Item[][], i: i32, j: i32): Item { return t[i]![j]!; }
  interface Board { left: Item; right: Item }
  interface Item { n: i32 }
  type Side = "right" | "left";
  function side(b: Board, s: Side): Item { return b[s]; }
  export let keep: i32 = 0;
  export let board: Board = { left: { n: 1 }, right: { n: 2 } };
  export let which: Side = "left";
  export function reach(t: Table, c: Item[][]): i32 {
    const r: Row = { v: 1, run: () => 2 };
    row(t, 0); cell(c, 0, 0); side(board, which);
    return r.v;
  }
`;

describe("conventions", () => {
  test("the index of an element is returned with its presence, and an absent one reads as absent", () => {
    const { call, text } = compileWith("interface Row { v: i32 } function row(t: Row[], i: i32): Row | undefined { return t[i]; } export function keep(t: Row[]): Row | undefined { return row(t, 0); }", {}, ({ shared, names, fn }) => {
      const { types: t, tys } = shared;
      const rows = tys.local(shared.program.defs.get(names.def("keep")).kind === "fn" ? firstParam(shared, names.def("keep")) : never());
      const abi = placeAbi(shared, names.def("row"));
      expect(abi.ty).toBe(t.option(t.i32));
      const find = fn("find", [{ name: "xs", ty: rows }, { name: "i", ty: t.i32 }], abi, (cx, xs, i) => {
        const size = cx.temp(t.i32, rv.rt("seq.length", [op.read(xs)], t.i32));
        const inside = cx.temp(t.bool, rv.binary("lt", op.read(i), size));
        returnPlace(cx, abi, { kind: "optional", ty: t.option(rowOf(shared, rows)), present: inside, payload: projectTarget(cx, target(xs), proj.index(op.read(i))), stored: false });
      });
      fn("read", [{ name: "xs", ty: rows }, { name: "i", ty: t.i32 }], { kind: "value", ty: t.option(rowOf(shared, rows)) }, (cx, xs, i) => {
        const found = callFn(cx, find, [{ abi: { kind: "value", ty: rows }, arg: target(xs) }, { abi: { kind: "value", ty: t.i32 }, arg: target(i) }]);
        cx.f.ret(valueOf(cx, placeOfCall(cx, abi, target(xs), found, t.option(rowOf(shared, rows)))));
      });
    });
    expect(call("read", "[{v:4},{v:5}]", "1")).toBe("{v:5}");
    expect(call("read", "[{v:4}]", "1")).toBe("undefined");
    expectMir(text, `// CHECK: fn @find(_0:xs: [Row], _1:i: i32) -> i32?`);
  });

  test("a property selected by a key: the callee returns the key over every property, the caller tests it", () => {
    const { call, state } = compileWith(ROWS, {}, ({ shared, names, fn }) => {
      const { types: t, tys } = shared;
      const board = tys.global(names.def("board"));
      const side = tys.global(names.def("which"));
      const abi = placeAbi(shared, names.def("side"));
      const pick = fn("pick", [{ name: "b", ty: board }, { name: "s", ty: side }], abi, (cx, b, s) => returnPlace(cx, abi, keyedTarget(cx, target(b), op.read(s))));
      fn("write", [{ name: "s", ty: side }, { name: "v", ty: t.i32 }], { kind: "value", ty: t.unit }, (cx, s, v) => {
        const root = target(shared.state.global(cx.f, names.def("board")));
        const key = callFn(cx, pick, [{ abi: { kind: "value", ty: board }, arg: root }, { abi: { kind: "value", ty: side }, arg: target(s) }]);
        const item = placeOfCall(cx, abi, root, key, tys.result(names.def("side")));
        if (item.kind !== "target") throw new Error("the place is present");
        withTarget(cx, projectTarget(cx, item, proj.field("n")), (at) => cx.f.assign(at, rv.use(op.read(v))));
        cx.f.ret();
      });
    });
    call("write", '"right"', "9");
    expect(state("board")).toBe("{left:{n:1},right:{n:9}}");
    call("write", '"left"', "8");
    expect(state("board")).toBe("{left:{n:8},right:{n:9}}");
  });

  test("several indices come back together", () => {
    const { call, text } = compileWith(ROWS, {}, ({ shared, names, fn }) => {
      const { types: t, tys } = shared;
      const grid = tys.local(firstParam(shared, names.def("cell")));
      const abi = placeAbi(shared, names.def("cell"));
      const params = [{ name: "g", ty: grid }, { name: "i", ty: t.i32 }, { name: "j", ty: t.i32 }];
      const at = fn("at", params, abi, (cx, g, i, j) => returnPlace(cx, abi, projectTarget(cx, target(g), proj.index(op.read(i)), proj.index(op.read(j)))));
      fn("set", params, { kind: "value", ty: grid }, (cx, g, i, j) => {
        const passed = [g, i, j].map((from) => ({ abi: { kind: "value" as const, ty: from.ty }, arg: target(from) }));
        const item = placeOfCall(cx, abi, target(g), callFn(cx, at, passed), tys.result(names.def("cell")));
        if (item.kind !== "target") throw new Error("the place is present");
        cx.f.assign(projectTarget(cx, item, proj.field("n")).base, rv.use(cx.f.i32(7)));
        cx.f.ret(op.read(g));
      });
    });
    expect(call("set", "[[{n:1}],[{n:2},{n:3}]]", "1", "0")).toBe("[[{n:1}],[{n:7},{n:3}]]");
    expectMir(text, `// CHECK: fn @at({{.*}}) -> [i32; 2]`);
  });

  test("an optional alias is passed to a mut parameter by its case, and the writes reach the element", () => {
    const { call } = compileWith("interface Row { v: i32 } export function keep(t: Row[]): i32 { return 0; }", {}, ({ shared, names, fn }) => {
      const { types: t, tys } = shared;
      const rows = tys.local(firstParam(shared, names.def("keep")));
      const row = rowOf(shared, rows);
      const abi: ParamAbi = { kind: "optional", mode: "mut", flag: "value", ty: t.option(row), payload: row };
      const bump = shared.b.addFn(
        { name: "bump", role: "function", params: [{ name: "pPresent", ty: t.bool }, { name: "p", ty: row, binding: "mut" }], ret: t.bool },
        (f, present, p) => {
          f.assign(f.local(p, proj.field("v")), rv.use(f.i32(77)));
          f.ret(f.read(present));
        },
      );
      const run = (cx: FnCx, xs: ReturnType<typeof target>, arg: Parameters<typeof callFn>[2][number]["arg"]) => {
        const given = callFn(cx, bump, [{ abi, arg }]);
        const first = op.read(projectTarget(cx, xs, proj.index(cx.f.i32(0)), proj.field("v")).base);
        const was = cx.slot(t.i32);
        cx.f.if_(given, () => cx.f.assign(was, rv.use(first)), () => cx.f.assign(was, rv.unary("neg", first)));
        cx.f.ret(op.read(was));
      };
      const int = { kind: "value", ty: t.i32 } as const;
      fn("alias", [{ name: "xs", ty: rows }, { name: "has", ty: t.bool }], int, (cx, xs, has) =>
        run(cx, target(xs), { kind: "optional", ty: t.option(row), present: op.read(has), payload: projectTarget(cx, target(xs), proj.index(cx.f.i32(0))), stored: false }),
      );
      fn("omitted", [{ name: "xs", ty: rows }], int, (cx, xs) => run(cx, target(xs), operandValue(op.none(t.option(row)))));
    });
    expect(call("alias", "[{v:1}]", "true")).toBe("77");
    expect(call("alias", "[{v:1}]", "false")).toBe("-1");
    expect(call("omitted", "[{v:1}]")).toBe("-1");
  });

  test("a payload without a default value gets a placeholder", () => {
    const { call } = compileWith(ROWS, {}, ({ shared, names, fn }) => {
      const { types: t, tys } = shared;
      const option = tys.result(names.def("row"));
      const row = t.get(option);
      if (row.kind !== "option") throw new Error("the result is an option");
      const abi: ParamAbi = { kind: "optional", mode: "value", flag: "value", ty: option, payload: row.inner };
      const has = shared.b.addFn({ name: "has", role: "function", params: [{ name: "pPresent", ty: t.bool }, { name: "p", ty: row.inner }], ret: t.bool }, (f, present) => f.ret(f.read(present)));
      fn("run", [], { kind: "value", ty: t.bool }, (cx) => cx.f.ret(callFn(cx, has, [{ abi, arg: operandValue(op.none(option)) }])));
    });
    expect(call("run")).toBe("false");
  });
});

function firstParam(shared: Shared, def: DefId): LocalId {
  const fn = shared.program.defs.get(def);
  const [param] = fn.kind === "fn" ? fn.params : [];
  return param?.local ?? never();
}

function rowOf({ types }: Shared, rows: TyId): TyId {
  return types.elementType(rows) ?? never();
}

function never(): never {
  throw new Error("the source has another form");
}
