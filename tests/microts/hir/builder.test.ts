import { expect, test } from "bun:test";
import type { HirFnDef } from "../../../microts/compiler/hir/nodes.ts";
import { walkProgram } from "../../../microts/compiler/hir/visit.ts";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import type { DefId } from "../../../microts/compiler/support/ids.ts";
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

test("an error operand gives an error result", () => {
  const { b, t } = new Kit("solid");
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
