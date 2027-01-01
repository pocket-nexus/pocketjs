import { expect, test } from "bun:test";
import type { HirExpr, HirStmt } from "../../../microts/compiler/hir/nodes.ts";
import {
  exprKinds,
  forEachChildExpr,
  forEachChildStmt,
  forEachNestedBlock,
  forEachStmtExpr,
  isPlaceExpr,
  placeRoot,
  stmtKinds,
  walkExpr,
  walkFn,
  walkProgram,
  walkStmt,
} from "../../../microts/compiler/hir/visit.ts";
import type { ExprId } from "../../../microts/compiler/support/ids.ts";
import { literals } from "../types/helpers.ts";
import { Kit, SPAN } from "./kit.ts";
import { allSamples, vueForms } from "./samples.ts";

const samples = allSamples();

/** The text of a string literal; the kind of any other expression. */
function label(expr: HirExpr): string {
  return expr.kind === "literal" && expr.value.kind === "str" ? expr.value.value : expr.kind;
}

function childLabels(expr: HirExpr): string {
  const out: string[] = [];
  forEachChildExpr(expr, (child) => out.push(label(child)));
  return out.join(" ");
}

test("the samples contain every expression and statement kind", () => {
  const exprs = new Set<string>();
  const stmts = new Set<string>();
  for (const { program } of samples) {
    walkProgram(program, { enterExpr: (e) => void exprs.add(e.kind), enterStmt: (s) => void stmts.add(s.kind) });
  }
  expect(exprKinds.filter((kind) => !exprs.has(kind))).toEqual([]);
  expect(stmtKinds.filter((kind) => !stmts.has(kind))).toEqual([]);
  expect(new Set(exprKinds).size).toBe(exprKinds.length);
});

test("a program walk reaches every expression once", () => {
  for (const { name, program } of samples) {
    const seen = new Map<ExprId, number>();
    walkProgram(program, { enterExpr: (e) => void seen.set(e.id, (seen.get(e.id) ?? 0) + 1) });
    expect([name, seen.size]).toEqual([name, program.exprCount]);
    expect([name, [...seen].filter(([, count]) => count > 1)]).toEqual([name, []]);
  }
});

test("sub-expressions come in evaluation order", () => {
  const k = new Kit("solid");
  const { t, b } = k;
  const s = (text: string) => k.str(text);
  const any = t.view;
  const span = SPAN;
  const binder = b.local({ name: "x", ty: t.str, mutable: false, owner: b.declareFn({ name: "f", module: k.module("m").id, span, role: "function", parent: null, async: false, exported: false }), origin: "binder", span });
  const attrs = [
    { kind: "class", value: s("class"), span },
    { kind: "style", entries: [{ prop: "opacity", value: s("style1"), span }, { prop: "gap", value: s("style2"), span }], span },
    { kind: "prop", name: "src", value: s("prop"), span },
    { kind: "event", event: "press", handler: s("event"), span },
    { kind: "ref", target: s("ref"), span },
  ] as const;
  const equals = { kind: "fn", fn: s("equals") } as const;

  const cases: [HirExpr, string][] = [
    [b.expr("cond", { cond: s("c"), then: s("t"), else: s("e") }, any, span), "c t e"],
    [b.expr("call", { callee: s("f"), args: [s("a"), s("b")] }, any, span), "f a b"],
    [b.expr("index", { object: s("o"), index: s("i") }, any, span), "o i"],
    [b.expr("optChain", { base: s("base"), binder, body: s("body") }, any, span), "base body"],
    [b.assign(s("place"), "set", s("value"), span), "place value"],
    [k.text("text", s("a"), "text", s("b")), "a b"],
    [b.expr("object", { shape: t.internShape([]), parts: [{ kind: "spread", value: s("a"), span }, { kind: "field", name: "n", value: s("b"), span }] }, any, span), "a b"],
    [b.expr("seq", { stmts: [b.exprStmt(s("stmt"))], value: s("value") }, any, span), "value"],
    [b.expr("task.animate", { node: s("node"), prop: "opacity", to: s("to"), options: { duration: s("duration"), easing: s("easing"), delay: s("delay"), span } }, any, span), "node to duration easing delay"],
    [b.expr("task.animate", { node: s("node"), prop: "opacity", to: s("to"), options: null }, any, span), "node to"],
    [b.expr("solid.createSignal", { init: s("init"), equals }, any, span), "init equals"],
    [b.expr("solid.createMemo", { compute: s("compute"), init: s("init"), equals }, any, span), "compute init equals"],
    [b.expr("solid.createEffect", { flavor: "computed", fn: s("fn"), init: s("init") }, any, span), "fn init"],
    [b.expr("solid.on", { deps: [s("a"), s("b")], single: false, fn: s("fn"), defer: false }, any, span), "a b fn"],
    [b.expr("solid.element", { element: "View", attrs, children: [s("child")] }, any, span), "class style1 style2 prop event ref child"],
    [b.expr("solid.component", { callee: s("callee"), typeArgs: [], props: [{ kind: "prop", name: "p", value: s("a"), getter: true, span }, { kind: "spread", value: s("b"), span }] }, any, span), "callee a b"],
    [b.expr("solid.show", { when: s("when"), keyed: true, fallback: s("fallback"), children: s("children") }, any, span), "when children fallback"],
    [b.expr("solid.switch", { fallback: s("fallback"), matches: [{ when: s("w1"), keyed: false, children: s("c1"), span }, { when: s("w2"), keyed: false, children: s("c2"), span }] }, any, span), "w1 c1 w2 c2 fallback"],
    [b.expr("solid.for", { flavor: "keyed", each: s("each"), by: s("by"), fallback: s("fallback"), children: s("children") }, any, span), "each by children fallback"],
    [b.expr("solid.provider", { context: s("context"), value: s("value"), children: s("children") }, any, span), "context value children"],
    [b.expr("vue.computed", { get: s("get"), set: s("set") }, any, span), "get set"],
    [b.expr("vue.watch", { sources: [s("a"), s("b")], single: false, callback: s("cb"), immediate: false, once: false, deep: false, flush: "pre" }, any, span), "a b cb"],
    [b.expr("vue.element", { element: "View", attrs, children: [s("child")], show: s("show") }, any, span), "class style1 style2 prop event ref child show"],
    [b.expr("vue.if", { branches: [{ cond: s("c1"), children: [s("a"), s("b")], span }, { cond: null, children: [s("c")], span }] }, any, span), "c1 a b c"],
    [b.expr("vue.for", { source: s("source"), sourceKind: "array", value: null, index: null, key: s("key"), children: [s("child")] }, any, span), "source key child"],
    [b.expr("vue.component", { component: b.localInfo(binder).owner, typeArgs: [], props: [{ name: "p", value: s("prop"), span }], models: [{ name: "m", target: s("model"), span }], listeners: [{ event: "e", handler: s("listener"), span }], slots: [{ name: "s", content: s("slot"), span }] }, any, span), "prop model listener slot"],
    [b.expr("vue.slotOutlet", { name: "s", props: [{ name: "p", value: s("prop"), span }], fallback: [s("fallback")] }, any, span), "prop fallback"],
  ];
  for (const [expr, order] of cases) expect([expr.kind, childLabels(expr)]).toEqual([expr.kind, order]);
});

test("statement parts are separated by what they are", () => {
  const k = new Kit("solid");
  const { b } = k;
  const s = (text: string) => b.exprStmt(k.str(text));
  const loop = b.stmt("for", { init: [s("init")], cond: k.str("cond"), step: k.str("step"), body: b.block([s("body")], SPAN) }, SPAN);
  const clause = (test: string, body: string) => ({ tests: [k.str(test)], isDefault: false, body: b.block([s(body)], SPAN), fallsThrough: false, span: SPAN });
  const choice = b.stmt("switch", { scrutinee: k.str("on"), clauses: [clause("t1", "b1"), clause("t2", "b2")], exhaustive: false }, SPAN);

  const exprsOf = (stmt: HirStmt) => collect((add) => forEachStmtExpr(stmt, (e) => add(label(e))));
  const stmtsOf = (stmt: HirStmt) => collect((add) => forEachChildStmt(stmt, (child) => add(...exprsOf(child))));
  const walked = (stmt: HirStmt) => collect((add) => walkStmt(stmt, { enterExpr: (e) => add(label(e)) }));

  expect(exprsOf(loop)).toEqual(["cond", "step"]);
  expect(stmtsOf(loop)).toEqual(["init", "body"]);
  expect(collect((add) => forEachNestedBlock(loop, (block) => add(String(block.stmts.length))))).toEqual(["1"]);
  expect(walked(loop)).toEqual(["init", "cond", "body", "step"]);
  expect(walked(b.stmt("labeled", { label: "l", body: loop }, SPAN))).toEqual(["init", "cond", "body", "step"]);
  expect(walked(choice)).toEqual(["on", "t1", "b1", "t2", "b2"]);
  expect(walked(b.stmt("doWhile", { body: b.block([s("body")], SPAN), cond: k.str("cond") }, SPAN))).toEqual(["body", "cond"]);
});

test("hooks run before and after the parts of a node, and false skips them", () => {
  const k = new Kit("solid");
  const { b } = k;
  const seq = b.expr("seq", { stmts: [b.exprStmt(k.str("a"))], value: k.str("b") }, k.t.str, SPAN);
  const events = (skip: string) =>
    collect((add) =>
      walkExpr(seq, {
        enterExpr: (e) => (add(`<${label(e)}`), label(e) !== skip),
        leaveExpr: (e) => add(`${label(e)}>`),
        enterStmt: (s) => (add(`<${s.kind}`), s.kind !== skip),
        leaveStmt: (s) => add(`${s.kind}>`),
      }),
    ).join(" ");
  expect(events("")).toBe("<seq <expr <a a> expr> <b b> seq>");
  expect(events("expr")).toBe("<seq <expr <b b> seq>");
  expect(events("seq")).toBe("<seq");
});

test("a component walk includes the macro expressions and no lambda body", () => {
  const { program } = vueForms();
  const field = [...program.defs].find((def) => def.kind === "fn" && def.name === "Field");
  if (field?.kind !== "fn") throw new Error("the sample has no Field component");
  const kinds = collect((add) => walkFn(field, { enterExpr: (e) => add(e.kind) }));
  expect(kinds[0]).toBe("vue.model");
  // `expose version = 2`.
  expect(kinds.at(-1)).toBe("literal");

  const app = [...program.defs].find((def) => def.kind === "fn" && def.name === "App");
  if (app?.kind !== "fn") throw new Error("the sample has no App component");
  const appKinds = collect((add) => walkFn(app, { enterExpr: (e) => add(e.kind) }));
  expect(appKinds).toContain("lambda");
  // `host.log` is called in watcher callbacks only.
  expect(appKinds).not.toContain("intrinsic");
});

test("a place has a root, any other expression has none", () => {
  const k = new Kit("vue");
  const { t, b } = k;
  const m = k.module("m");
  const g = m.global("g", t.option(t.array(t.i32)), { mutable: true });
  const root = k.global(g);
  const array = b.narrow("some", "flow", root, t.array(t.i32));
  const element = b.expr("index", { object: array, index: k.i32(0) }, t.i32, SPAN);
  expect<HirExpr | null>(placeRoot(element)).toBe(root);
  expect(isPlaceExpr(element)).toBe(true);

  const ref = b.expr("vue.ref", { init: k.i32(0), shallow: false }, t.cell(t.i32, "readwrite", "vue-ref"), SPAN);
  const value = b.expr("vue.refValue", { ref }, t.i32, SPAN);
  expect<HirExpr | null>(placeRoot(value)).toBe(value);
  expect(isPlaceExpr(ref)).toBe(false);
  const coerced = b.coerce("enum-to-str", b.enumLit(t.internEnum(["a"]), "a", SPAN), t.str);
  expect(isPlaceExpr(coerced)).toBe(false);
  expect(isPlaceExpr(b.expr("index", { object: coerced, index: k.i32(0) }, literals(t, "a"), SPAN))).toBe(false);
});

function collect(run: (add: (...items: string[]) => void) => void): string[] {
  const out: string[] = [];
  run((...items) => void out.push(...items));
  return out;
}
