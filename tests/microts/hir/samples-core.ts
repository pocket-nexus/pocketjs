import type { HirExpr } from "../../../microts/compiler/hir/nodes.ts";
import { type FileId, idOf } from "../../../microts/compiler/support/ids.ts";
import { field, literals, object, optional, variant } from "../types/helpers.ts";
import { Kit, type Sample, SPAN } from "./kit.ts";

/** An extern module, generic functions, a class, and every core expression and statement that is valid. */
export function coreForms(): Sample {
  const k = new Kit("solid");
  const { t, b } = k;
  const { i32 } = t;

  const host = b.declareModule({ file: idOf<FileId>(1), name: "host/store", kind: "extern" });
  const read = b.externFn({ name: "read", module: host, span: SPAN, params: [{ name: "key", ty: t.str }], ret: t.option(i32), async: false });
  const volume = b.externGlobal({ name: "volume", module: host, span: SPAN, ty: i32, mutable: true });
  b.finishModule(host, { items: [read, volume], init: null, exports: new Map([["read", read], ["volume", volume]]), imports: [] });

  const m = k.module("core");
  const total = m.global("total", i32, { mutable: true });

  // function last<T>(items: T[]): T { return items[items.length - 1] }
  const last = m.item("last", false, b.declareFn({ name: "last", module: m.id, span: SPAN, role: "function", parent: null, async: false, exported: false }));
  const T = b.typeParam({ name: "T", span: SPAN, owner: last, constraint: null });
  const item = t.param(T);
  b.setSignature(last, { typeParams: [T], params: [t.array(item)], ret: item });
  k.define(last, m.id, [["items", t.array(item)]], null, (f, items) => {
    const index = k.bin("sub", k.length(k.local(items)), k.i32(1));
    f.return(b.expr("index", { object: k.local(items), index }, item, SPAN));
  });

  const pointShape = t.internShape([field("x", i32), field("y", i32), optional("name", t.str)], { name: "Point" });
  const point = t.object(pointShape);
  const literal = (x: HirExpr, y: HirExpr) =>
    b.expr("object", { shape: pointShape, parts: [{ kind: "field", name: "x", value: x, span: SPAN }, { kind: "field", name: "y", value: y, span: SPAN }] }, point, SPAN);
  const makePoint = m.fn("Point", { role: "constructor", params: [["x", i32]], ret: point }, (f, x) => {
    f.return(literal(k.local(x), k.i32(0)));
  });
  const norm = m.fn("norm", { role: "method", params: [["this", point]], ret: i32 }, (f, self) => {
    f.return(k.bin("add", k.field(k.local(self), "x"), k.field(k.local(self), "y")));
  });

  const phase = literals(t, "idle", "busy");
  const phaseDef = t.internEnum(["idle", "busy"]);
  const circle = variant(t, "circle", field("radius", i32));
  const square = variant(t, "square", field("side", i32));
  const figure = t.unionOf(t.internUnion("kind", [circle, square]));

  m.fn("expressions", { exported: true, params: [["flag", t.bool], ["figure", figure], ["names", t.array(t.str)]], ret: t.str }, (f, flag, shape, names) => {
    const p = f.var("p", k.call(k.fnRef(makePoint), k.i32(3)));
    f.do(k.set(k.field(k.local(p), "y"), k.call(k.fnRef(norm), k.local(p)), "add"));
    f.const("moved", b.expr("object", { shape: pointShape, parts: [{ kind: "spread", value: k.local(p), span: SPAN }, { kind: "field", name: "x", value: k.i32(-1), span: SPAN }] }, point, SPAN));
    f.const("fixed", b.expr("array", { parts: [{ kind: "item", value: k.i32(1) }, { kind: "item", value: k.i32(2) }] }, t.fixed(i32, 2), SPAN));
    const pair = f.const("pair", b.expr("tuple", { elems: [k.i32(7), k.str("seven")] }, t.tuple([i32, t.str]), SPAN));
    f.const("seven", k.tupleField(k.local(pair), 1, t.str));
    const more = b.expr("array", { parts: [{ kind: "spread", value: k.local(names) }, { kind: "item", value: k.str("z") }] }, t.array(t.str), SPAN);
    f.const("longest", k.call(k.fnRef(last, t.str), more));
    f.const("phase", b.expr("cond", { cond: k.local(flag), then: b.enumLit(phaseDef, "idle", SPAN), else: b.enumLit(phaseDef, "busy", SPAN) }, phase, SPAN));
    const both = b.expr("logical", { op: "and", left: b.unary("not", k.local(flag), SPAN), right: b.bool(true, SPAN) }, t.bool, SPAN);
    f.const("both", both);
    f.const("wide", b.coerce("int-to-float", b.unary("neg", k.i32(1), SPAN), t.f64));
    const found = f.const("found", k.call(k.fnRef(read), k.str("level")));
    f.const("level", b.expr("logical", { op: "coalesce", left: k.local(found), right: k.global(volume) }, i32, SPAN));
    f.const("sure", b.narrow("some", "assert", k.local(found), i32));
    const binder = f.local("value", i32, "binder");
    f.const("doubled", b.expr("optChain", { base: k.local(found), binder, body: k.bin("mul", k.local(binder), k.i32(2)) }, t.option(i32), SPAN));
    const radius = k.field(b.narrow("variant", "flow", k.local(shape), t.object(circle.shape)), "radius");
    const old = f.local("old", i32, "temp");
    const postfix = b.expr("seq", { stmts: [b.let(old, k.global(total), SPAN), b.exprStmt(k.set(k.global(total), k.i32(1), "add"))], value: k.local(old) }, i32, SPAN);
    f.const("before", postfix);
    f.const("absent", b.none(t.option(i32), SPAN));
    f.const("ratio", k.bin("div", b.float(1, t.f64, SPAN), b.float(0.5, t.f64, SPAN)));
    f.do(b.unitLit(SPAN));
    f.return(k.text("r=`", radius, "`"));
  });

  m.fn("statements", { exported: true, params: [["limit", i32]], ret: i32 }, (f, limit) => {
    const n = f.var("n", k.i32(0));
    const add = (value: HirExpr) => k.set(k.local(n), value, "add");
    f.add(b.stmt("if", { cond: k.bin("lt", k.local(limit), k.i32(0)), then: f.block(() => f.return(k.i32(0))), else: f.block(() => f.do(add(k.i32(1)))) }, SPAN));
    f.add(b.stmt("while", { cond: k.bin("lt", k.local(n), k.i32(10)), body: f.block(() => f.do(add(k.i32(2)))) }, SPAN));
    f.add(b.stmt("doWhile", { body: f.block(() => f.do(add(k.i32(3)))), cond: k.bin("lt", k.local(n), k.i32(20)) }, SPAN));

    const i = f.local("i", i32, "loop", true);
    const body = f.block(() => {
      f.add(b.stmt("if", { cond: k.bin("eq", k.local(i), k.i32(1)), then: f.block(() => f.add(b.stmt("continue", { label: "outer" }, SPAN))), else: null }, SPAN));
      f.add(b.stmt("break", { label: null }, SPAN));
    });
    const loop = b.stmt("for", { init: [b.let(i, k.i32(0), SPAN)], cond: k.bin("lt", k.local(i), k.local(limit)), step: k.set(k.local(i), k.i32(1), "add"), body }, SPAN);
    f.add(b.stmt("labeled", { label: "outer", body: loop }, SPAN));

    const each = f.local("each", i32, "binder");
    const values = b.expr("array", { parts: [{ kind: "item", value: k.i32(1) }, { kind: "item", value: k.i32(2) }] }, t.array(i32), SPAN);
    f.add(b.stmt("forOf", { binder: each, iterable: values, body: f.block(() => f.do(add(k.local(each)))) }, SPAN));
    f.add(
      b.stmt(
        "switch",
        {
          scrutinee: k.local(n),
          clauses: [
            { tests: [k.i32(1), k.i32(2)], isDefault: false, body: f.block(() => f.do(add(k.i32(4)))), fallsThrough: true, span: SPAN },
            { tests: [], isDefault: true, body: f.block(() => f.add(b.stmt("break", { label: null }, SPAN))), fallsThrough: false, span: SPAN },
          ],
          exhaustive: false,
        },
        SPAN,
      ),
    );
    f.add(b.stmt("block", { block: f.block(() => void f.const("inner", k.i32(5))) }, SPAN));
    f.return(k.local(n));
  });

  m.finish((f) => f.add(b.globalInit(total, k.i32(0), SPAN)), [host]);
  return k.sample("core-forms", { kind: "headless", module: m.id });
}

/** Async functions: a loop around awaits, a host request, and every task operation. */
export function asyncTasks(): Sample {
  const k = new Kit("solid");
  const { t, b } = k;
  const { i32 } = t;
  const wait = t.task(t.unit);

  const host = b.declareModule({ file: idOf<FileId>(1), name: "host/pages", kind: "extern" });
  const fetchPage = b.externFn({ name: "fetchPage", module: host, span: SPAN, params: [{ name: "page", ty: i32 }], ret: i32, async: true });
  b.finishModule(host, { items: [fetchPage], init: null, exports: new Map([["fetchPage", fetchPage]]), imports: [] });

  const m = k.module("tasks");
  const load = m.fn("load", { async: true, exported: true, params: [["pages", i32]], ret: i32 }, (f, pages) => {
    const total = f.var("total", k.i32(0));
    const page = f.local("page", i32, "loop", true);
    const body = f.block(() => {
      f.do(k.await(b.expr("task.frames", { count: k.i32(1) }, wait, SPAN)));
      f.do(k.set(k.local(total), k.await(k.call(k.fnRef(fetchPage), k.local(page))), "add"));
    });
    f.add(b.stmt("for", { init: [b.let(page, k.i32(0), SPAN)], cond: k.bin("lt", k.local(page), k.local(pages)), step: k.set(k.local(page), k.i32(1), "add"), body }, SPAN));
    f.return(k.local(total));
  });

  const ms = t.newtypeOf(t.internNewtype("Ms", i32, "ms"));
  const easing = t.internEnum(["linear", "in", "out"]);
  const ended = literals(t, "ended", "replaced", "dropped");
  const joined = t.unionOf(t.internUnion("kind", [variant(t, "done", field("value", i32)), variant(t, "cancelled")]));
  const start = (pages: number) => k.call(k.fnRef(load), k.i32(pages));

  m.fn("sequence", { async: true, exported: true }, (f) => {
    const node = f.const("node", b.expr("view.createNodeRef", {}, t.noderef, SPAN));
    f.do(k.await(b.expr("task.after", { ms: b.int(16n, ms, SPAN) }, wait, SPAN)));
    f.do(k.await(b.expr("task.until", { predicate: f.thunk("ready", t.bool, () => b.bool(true, SPAN)) }, wait, SPAN)));
    f.const("outcome", k.await(b.expr("task.join", { task: start(1) }, t.task(joined), SPAN)));
    f.const("both", k.await(b.expr("task.all", { members: [start(1), start(2)] }, t.task(t.tuple([i32, i32])), SPAN)));
    f.const("first", k.await(b.expr("task.any", { members: [start(3), start(4)] }, t.task(i32), SPAN)));
    const options = { duration: b.int(200n, ms, SPAN), easing: b.enumLit(easing, "out", SPAN), delay: b.int(50n, ms, SPAN), span: SPAN };
    f.const("fade", k.await(b.expr("task.animate", { node: k.local(node), prop: "opacity", to: k.f32(0.5), options }, t.task(ended), SPAN)));
    f.do(b.expr("task.jump", { node: k.local(node), prop: "opacity", value: k.f32(1) }, t.unit, SPAN));
    f.do(b.expr("task.cancel", { target: k.fnRef(load) }, t.unit, SPAN));
  });

  m.finish(undefined, [host]);
  return k.sample("async-tasks", { kind: "headless", module: m.id });
}

/** A program with a construct the frontend rejected. Not valid without a diagnostic. */
export function rejected(): Sample {
  const k = new Kit("solid");
  const m = k.module("rejected");
  m.finish((f) => f.do(k.b.error(SPAN)));
  return k.sample("rejected", { kind: "headless", module: m.id });
}

/** The type of a list row in the view samples. */
export function itemTy({ t }: Kit) {
  return object(t, [field("id", t.i32), field("label", t.str)], "Item");
}
