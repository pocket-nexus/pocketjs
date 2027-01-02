import { expect, test } from "bun:test";
import type { HirExpr, HirFnDef } from "../../../microts/compiler/hir/nodes.ts";
import { walkProgram } from "../../../microts/compiler/hir/visit.ts";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import type { DefId } from "../../../microts/compiler/support/ids.ts";
import { object, optional } from "../types/helpers.ts";
import { Kit, SPAN } from "./kit.ts";
import { counter } from "./samples.ts";

const HEADER = { span: SPAN, role: "function", parent: null, async: false, exported: false } as const;

test("expression ids are dense and nodes have the fields of their interface", () => {
  const { program } = counter();
  const ids = new Set<number>();
  walkProgram(program, { enterExpr: (e) => void ids.add(e.id) });
  expect([...ids].sort((a, b) => a - b)).toEqual(Array.from({ length: program.exprCount }, (_, i) => i));

  const k = new Kit("solid");
  expect(Object.keys(k.i32(1)).sort()).toEqual(["id", "kind", "span", "ty", "value"]);
  expect(k.b.return(null, SPAN)).toEqual({ kind: "return", value: null, span: SPAN });
});

test("the types of references follow from the tables", () => {
  const k = new Kit("solid");
  const { t, b } = k;
  const module = b.declareModule({ file: SPAN.file, name: "m", kind: "source" });
  // Each function refers to the other before either has a body.
  const signature = { typeParams: [], params: [t.i32], ret: t.str };
  const load = b.declareFn({ ...HEADER, name: "load", module, async: true, signature });
  const call = b.call(b.fnRef(load, SPAN), [k.i32(1)], SPAN);
  expect(call.callee.ty).toBe(t.fn([t.i32], t.str, true));
  expect(call.ty).toBe(t.task(t.str));
  expect(b.await(call, SPAN).ty).toBe(t.str);

  const pick = b.declareFn({ ...HEADER, name: "pick", module });
  const T = b.typeParam({ name: "T", span: SPAN, owner: pick, constraint: null });
  b.setSignature(pick, { typeParams: [T], params: [t.array(t.param(T))], ret: t.option(t.param(T)) });
  expect(b.fnRef(pick, SPAN, [t.bool]).ty).toBe(t.fn([t.array(t.bool)], t.option(t.bool)));
  expect(() => b.fnRef(pick, SPAN)).toThrow("pick takes 1 type arguments, not 0");

  expect(k.bin("lt", k.i32(1), k.i32(2)).ty).toBe(t.bool);
  expect(k.bin("add", k.f32(1), k.f32(2)).ty).toBe(t.f32);
});

test("the types of members follow from the operands", () => {
  const k = new Kit("vue");
  const { t, b } = k;
  const m = k.module("m");
  const points = m.global("points", t.array(t.i32));
  const pair = m.global("pair", t.fixed(t.str, 2));
  const at = (def: DefId, index: number) => b.index(k.global(def), k.i32(index), SPAN);
  expect(at(points, 0).ty).toBe(t.option(t.i32));
  expect(at(pair, 1).ty).toBe(t.str);
  expect(at(pair, 2).ty).toBe(t.option(t.str));
  expect(at(pair, -1).ty).toBe(t.option(t.str));
  expect(b.index(k.global(pair), at(points, 0), SPAN).ty).toBe(t.option(t.str));
  expect(b.indexTarget(k.global(points), k.i32(0), SPAN).ty).toBe(t.i32);
  expect(() => b.index(k.i32(1), k.i32(0), SPAN)).toThrow("an index applies to an array");

  const sizes = m.global("sizes", object(t, [optional("1", t.f32), optional("2", t.f32)]));
  const level = t.internEnum([1, 2]);
  expect(b.keyedField(k.global(sizes), b.enumLit(level, 2, SPAN), SPAN).ty).toBe(t.option(t.f32));
  expect(() => b.keyedField(k.global(sizes), b.enumLit(t.internEnum([true]), true, SPAN), SPAN)).toThrow("the object has no property true");

  const found = m.global("found", t.option(t.i32));
  const binder = b.local({ name: "x", ty: t.i32, mutable: false, owner: m.init, origin: "binder", span: SPAN });
  const chain = (body: HirExpr) => b.optChain(k.global(found), binder, body, SPAN).ty;
  expect(chain(k.i32(1))).toBe(t.option(t.i32));
  expect(chain(k.global(found))).toBe(t.option(t.i32));
  expect(chain(b.unitLit(SPAN))).toBe(t.unit);

  const state = m.global("state", t.cell(t.str, "readwrite", "vue-reactive"));
  expect(b.reactiveValue(k.global(state), SPAN).ty).toBe(t.str);
  expect(b.refValue(k.global(state), SPAN).ty).toBe(t.str);
  expect(() => b.reactiveValue(k.i32(1), SPAN)).toThrow('expected a type of kind "cell"');
});

test("the types of operators and assignments follow from the operands", () => {
  const k = new Kit("solid");
  const { t, b } = k;
  const m = k.module("m");
  const name = k.global(m.global("name", t.str, { mutable: true }));
  const cache = k.global(m.global("cache", t.option(t.i32), { mutable: true }));
  expect(b.unary("isSome", cache, SPAN).ty).toBe(t.bool);
  expect(b.unary("neg", k.i32(1), SPAN).ty).toBe(t.i32);
  expect(b.assign(name, "concat", k.i32(1), SPAN).ty).toBe(t.str);
  // `cache ??= 1` leaves a present value.
  expect(b.assign(cache, "coalesce", k.i32(1), SPAN).ty).toBe(t.i32);
  expect(b.throw(name, SPAN)).toEqual({ kind: "throw", value: name, span: SPAN });
});

test("a generic nested function is instantiated at each reference", () => {
  const k = new Kit("solid");
  const { t, b } = k;
  const m = k.module("m");
  const same = k.generic(m.id, m.init, "same", (T) => ({ params: [["x", T]], ret: T }), (f, T, x) => {
    expect(b.lambda(f.id, SPAN, [T]).ty).toBe(t.fn([T], T));
    f.return(k.local(x));
  });
  const reference = b.lambda(same, SPAN, [t.str]);
  expect([reference.ty, reference.typeArgs]).toEqual([t.fn([t.str], t.str), [t.str]]);
  expect(() => b.lambda(same, SPAN)).toThrow("same takes 1 type arguments, not 0");
});

test("a thunk owns what its expression creates and returns the value", () => {
  const k = new Kit("solid");
  const { t, b } = k;
  const m = k.module("m");
  let inner: DefId | null = null;
  const outer = m.fn("outer", {}, (f) => {
    const title = b.thunk({ name: "title", parent: f.id, span: SPAN }, (def) => {
      const nested = b.thunk({ name: "nested", parent: def, span: SPAN }, (at) => {
        inner = at;
        return k.i32(1);
      });
      return b.call(nested, [], SPAN);
    });
    expect([title.kind, title.typeArgs]).toEqual(["lambda", []]);
    expect(title.ty).toBe(t.fn([], t.i32));
    f.do(title);
  });
  m.finish();
  const { defs } = b.finish({ kind: "headless", module: m.id });
  const thunk = [...defs].find((def) => def.name === "title");
  if (thunk?.kind !== "fn" || inner === null) throw new Error("the thunk is not a function");
  const [only, ...more] = thunk.body.stmts;
  expect({ ...thunk, body: [only?.kind, more.length] }).toEqual({
    kind: "fn",
    id: thunk.id,
    name: "title",
    module: m.id,
    span: SPAN,
    role: "thunk",
    parent: outer,
    typeParams: [],
    params: [],
    ret: t.i32,
    async: false,
    exported: false,
    body: ["return", 0],
    vue: null,
  });
  expect(defs.get(inner)).toMatchObject({ role: "thunk", parent: thunk.id, module: m.id });
});

test("an error operand gives an error result", () => {
  const k = new Kit("solid");
  const { b, t } = k;
  expect(b.index(b.error(SPAN), k.i32(0), SPAN).ty).toBe(t.error);
  expect(b.keyedField(b.error(SPAN), k.str("a"), SPAN).ty).toBe(t.error);
  expect(b.refValue(b.error(SPAN), SPAN).ty).toBe(t.error);
  expect(b.thunk({ name: "x", parent: k.module("m").init, span: SPAN }, () => b.error(SPAN)).ty).toBe(t.fn([], t.error));
  expect(b.call(b.error(SPAN), [], SPAN).ty).toBe(t.error);
  expect(b.await(b.error(SPAN), SPAN).ty).toBe(t.error);
});

test("finish requires every declaration to be completed", () => {
  const open = new Kit("solid");
  const module = open.b.declareModule({ file: SPAN.file, name: "m", kind: "source" });
  expect(() => open.b.finish({ kind: "headless", module })).toThrow("module m was declared and not finished");

  const k = new Kit("solid");
  const m = k.module("m");
  k.b.declareFn({ ...HEADER, name: "later", module: m.id });
  m.finish();
  expect(() => k.b.finish({ kind: "headless", module: m.id })).toThrow("function later was declared and not defined");
  expect(() => k.b.finishModule(m.id, { items: [], init: null, exports: new Map(), imports: [] })).toThrow("already finished");
});

test("a finished program does not change", () => {
  const k = new Kit("solid");
  const m = k.module("m");
  m.finish();
  k.b.finish({ kind: "headless", module: m.id });
  expect(() => k.i32(1)).toThrow(CompilerBug);
  expect(() => m.global("g", k.t.i32)).toThrow(CompilerBug);
});

test("a function body must agree with the signature", () => {
  const k = new Kit("solid");
  const { t, b } = k;
  const m = k.module("m");
  const body = b.block([], SPAN);
  const declare = (): DefId => b.declareFn({ ...HEADER, name: "f", module: m.id, signature: { typeParams: [], params: [t.i32], ret: t.unit } });
  const local = (owner: DefId, ty = t.i32) => ({ local: b.local({ name: "x", ty, mutable: false, owner, origin: "param", span: SPAN }), span: SPAN });
  const define = (id: DefId, params: HirFnDef["params"], vue: HirFnDef["vue"] = null) => () => b.defineFn(id, { params, body, vue });

  const f = declare();
  expect(define(f, [])).toThrow("f has 1 parameters, 0 were defined");
  expect(define(f, [local(f, t.str)])).toThrow("another type than its signature");
  expect(define(f, [local(m.init)])).toThrow("x is not a parameter of f");
  expect(define(f, [local(f)], { props: [], emits: [], models: [], slots: [], expose: [] })).toThrow('belong to an "sfc-setup" function');
  define(f, [local(f)])();
  expect(define(f, [local(f)])).toThrow("is not a declared, undefined function");

  const unsigned = b.declareFn({ ...HEADER, name: "g", module: m.id });
  expect(() => b.fnRef(unsigned, SPAN)).toThrow("without a signature");
});
