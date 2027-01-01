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
  seqStmts,
  stmtKinds,
  walkExpr,
  walkFn,
  walkProgram,
  walkStmt,
} from "../../../microts/compiler/hir/visit.ts";
import type { ExprId } from "../../../microts/compiler/support/ids.ts";
import { field, literals, object } from "../types/helpers.ts";
import { classAttr, eventAttr, Kit, propAttr, refAttr, SPAN, styleAttr, styleProp, styleSpread } from "./kit.ts";
import { directExprs, nestedExprs } from "./reflect.ts";
import { allSamples, vueForms } from "./samples.ts";
import { ruleCases } from "./verify-cases.ts";

/** The samples, and the small programs the verifier accepts. */
const samples = [...allSamples(), ...ruleCases.map(({ rule, when, valid }) => ({ ...valid(), name: `${rule}: ${when}` }))];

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
  // A rule program may leave a node out that it built.
  const complete = new Set(allSamples().map(({ name }) => name));
  for (const { name, program } of samples) {
    const seen = new Map<ExprId, number>();
    walkProgram(program, { enterExpr: (e) => void seen.set(e.id, (seen.get(e.id) ?? 0) + 1) });
    const expected = complete.has(name) ? program.exprCount : nestedExprs([...program.defs].filter((def) => def.kind === "fn")).length;
    expect([name, seen.size]).toEqual([name, expected]);
    expect([name, [...seen].filter(([, count]) => count > 1)]).toEqual([name, []]);
  }
});

const ids = (exprs: readonly HirExpr[]) => exprs.map((e) => e.id).sort((a, b) => a - b);

test("the parts of a node are all the expressions it holds", () => {
  for (const { name, program } of samples) {
    for (const def of program.defs) {
      if (def.kind !== "fn") continue;
      const walked: HirExpr[] = [];
      walkFn(def, {
        enterExpr: (expr) => {
          walked.push(expr);
          const children: HirExpr[] = [];
          forEachChildExpr(expr, (child) => children.push(child));
          // The statements of a `seq` are parts of it, but not sub-expressions.
          expect([name, expr.kind, ids([...children, ...directExprs(seqStmts(expr))])]).toEqual([name, expr.kind, ids(directExprs(expr))]);
        },
      });
      expect([name, def.name, ids(walked)]).toEqual([name, def.name, ids(nestedExprs([def.body, def.vue]))]);
    }
  }
});

test("a thunk is walked as a definition and not at its lambda node", () => {
  const k = new Kit("solid");
  const m = k.module("m");
  m.fn("f", { ret: k.t.view }, (f) => f.return(f.insert(() => k.str("deferred"))));
  m.finish();
  const program = k.b.finish({ kind: "headless", module: m.id });
  const labels = (name: string) => {
    const def = [...program.defs].find((d) => d.name === name);
    if (def?.kind !== "fn") throw new Error(`no function ${name}`);
    return collect((add) => walkFn(def, { enterExpr: (e) => add(label(e)) }));
  };
  expect(labels("f")).toEqual(["solid.insert", "lambda"]);
  expect(labels("insert")).toEqual(["coerce", "deferred"]);
  const all = collect((add) => walkProgram(program, { enterExpr: (e) => add(label(e)) }));
  expect(all.filter((text) => text === "deferred")).toHaveLength(1);
});

test("sub-expressions come in evaluation order", () => {
  const k = new Kit("solid");
  const { t, b } = k;
  const s = (text: string) => k.str(text);
  const any = t.view;
  const span = SPAN;
  const binder = b.local({ name: "x", ty: t.str, mutable: false, owner: b.declareFn({ name: "f", module: k.module("m").id, span, role: "function", parent: null, async: false, exported: false }), origin: "binder", span });
  const attrs = [
    classAttr(s("class")),
    styleAttr(styleProp("opacity", s("style1")), styleSpread(s("style2"))),
    propAttr("src", s("prop")),
    eventAttr("press", s("event")),
    refAttr(s("ref")),
  ];
  const props = [{ kind: "prop", name: "p", value: s("prop"), bound: true, span }, { kind: "spread", value: s("bind"), span }] as const;
  const equals = { kind: "fn", fn: s("equals") } as const;

  const item = (text: string) => ({ kind: "item", value: s(text) }) as const;
  const part = (text: string) => ({ kind: "expr", value: s(text) }) as const;
  const cases: [HirExpr, string][] = [
    [k.bin("add", s("l"), s("r")), "l r"],
    [b.expr("logical", { op: "and", left: s("l"), right: s("r") }, any, span), "l r"],
    [b.expr("array", { parts: [item("a"), { kind: "spread", value: s("b") }, item("c")] }, any, span), "a b c"],
    [b.expr("tuple", { elems: [s("a"), s("b")] }, any, span), "a b"],
    [b.expr("intrinsic", { op: "str.replace", typeArgs: [], args: [s("a"), s("b"), s("c")] }, any, span), "a b c"],
    [b.expr("task.all", { members: [s("a"), s("b")] }, any, span), "a b"],
    [b.expr("task.any", { members: [s("a"), s("b")] }, any, span), "a b"],
    [b.expr("task.jump", { node: s("node"), prop: "opacity", value: s("value") }, any, span), "node value"],
    [b.expr("solid.setSignal", { setter: s("setter"), value: s("value"), updater: false }, any, span), "setter value"],
    [b.expr("solid.mergeProps", { sources: [s("a"), s("b")] }, any, span), "a b"],
    [b.expr("solid.fragment", { children: [s("a"), s("b")] }, any, span), "a b"],
    [b.expr("vue.emit", { event: "e", args: [s("a"), s("b")] }, any, span), "a b"],
    [b.expr("vue.text", { parts: [part("a"), { kind: "text", value: "t" }, part("b")] }, any, span), "a b"],
    [b.expr("vue.fragment", { children: [s("a"), s("b")] }, any, span), "a b"],
    [b.expr("cond", { cond: s("c"), then: s("t"), else: s("e") }, any, span), "c t e"],
    [b.expr("call", { callee: s("f"), args: [s("a"), s("b")] }, any, span), "f a b"],
    [b.expr("index", { object: s("o"), index: s("i") }, any, span), "o i"],
    [b.expr("keyedField", { object: s("o"), key: s("k") }, any, span), "o k"],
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
    [b.expr("view.classList", { parts: [{ value: s("a"), when: s("when") }, { value: s("b"), when: null }] }, any, span), "a when b"],
    [b.expr("solid.cond", { test: s("test"), then: s("then"), else: s("else") }, any, span), "test then else"],
    [b.expr("solid.component", { callee: s("callee"), props: [{ kind: "prop", name: "p", value: s("a"), getter: true, span }, { kind: "spread", value: s("b"), span }] }, any, span), "callee a b"],
    [b.expr("solid.show", { when: s("when"), keyed: true, fallback: s("fallback"), children: s("children") }, any, span), "when children fallback"],
    [b.expr("solid.switch", { fallback: s("fallback"), matches: [{ when: s("w1"), keyed: false, children: s("c1"), span }, { when: s("w2"), keyed: false, children: s("c2"), span }] }, any, span), "w1 c1 w2 c2 fallback"],
    [b.expr("solid.for", { flavor: "keyed", each: s("each"), by: s("by"), fallback: s("fallback"), children: s("children") }, any, span), "each by children fallback"],
    [b.expr("solid.provider", { context: s("context"), value: s("value"), children: s("children") }, any, span), "context value children"],
    [b.expr("vue.computed", { get: s("get"), set: s("set") }, any, span), "get set"],
    [b.expr("vue.watch", { sources: [s("a"), s("b")], single: false, callback: s("cb"), immediate: false, once: false, deep: false, flush: "pre" }, any, span), "a b cb"],
    [b.expr("vue.element", { element: "View", attrs, children: [s("child")], show: s("show"), key: s("key") }, any, span), "key class style1 style2 prop event ref child show"],
    [b.expr("vue.if", { branches: [{ cond: s("c1"), body: s("a"), span }, { cond: null, body: s("b"), span }] }, any, span), "c1 a b"],
    [b.expr("vue.for", { source: s("source"), sourceKind: "array", row: s("row"), key: s("key") }, any, span), "source key row"],
    [
      b.expr(
        "vue.component",
        {
          component: b.localInfo(binder).owner,
          typeArgs: [],
          props,
          attrs: [classAttr(s("class"))],
          listeners: [{ event: "e", handler: s("listener"), span }],
          slots: [{ name: "s", content: s("slot"), when: s("when"), span }],
          key: s("key"),
          show: s("show"),
          ref: s("ref"),
        },
        any,
        span,
      ),
      "key prop bind class listener ref when slot show",
    ],
    [b.expr("vue.slotOutlet", { name: "s", props, fallback: s("fallback") }, any, span), "prop bind fallback"],
  ];
  for (const [expr, order] of cases) expect([expr.kind, childLabels(expr)]).toEqual([expr.kind, order]);

  // No kind with an order is missing above.
  const covered = new Set<string>(cases.map(([expr]) => expr.kind));
  const ordered = new Set<string>();
  for (const { program } of samples) {
    walkProgram(program, { enterExpr: (e) => void (childLabels(e).includes(" ") && ordered.add(e.kind)) });
  }
  expect([...ordered].filter((kind) => !covered.has(kind))).toEqual([]);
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

test("a component walk has the macro defaults first, the exposed values last and no lambda body", () => {
  const { program } = vueForms();
  const kindsOf = (name: string) => {
    const def = [...program.defs].find((d) => d.kind === "fn" && d.name === name);
    if (def?.kind !== "fn") throw new Error(`the sample has no component ${name}`);
    return collect((add) => walkFn(def, { enterExpr: (e) => add(e.kind) }));
  };
  const field = kindsOf("Field");
  // The defaults of the prop `size` and of the model, then `defineModel()`; `expose version = 2`.
  expect(field.slice(0, 3)).toEqual(["lambda", "lambda", "vue.model"]);
  expect(field.at(-1)).toBe("literal");

  const app = kindsOf("App");
  expect(app).toContain("lambda");
  // `host.log` is called in watcher callbacks only.
  expect(app).not.toContain("intrinsic");
});

test("a place has a root, any other expression has none", () => {
  const k = new Kit("vue");
  const { t, b } = k;
  const m = k.module("m");
  const g = m.global("g", t.option(t.array(t.i32)), { mutable: true });
  const root = k.global(g);
  const array = b.narrow("some", "flow", root, t.array(t.i32));
  const element = b.indexTarget(array, k.i32(0), SPAN);
  expect<HirExpr | null>(placeRoot(element)).toBe(root);
  expect(isPlaceExpr(element)).toBe(true);

  const ref = b.expr("vue.ref", { init: k.i32(0), shallow: false }, t.cell(t.i32, "readwrite", "vue-ref"), SPAN);
  const value = b.refValue(ref, SPAN);
  expect<HirExpr | null>(placeRoot(value)).toBe(value);

  const counts = object(t, [field("a", t.i32), field("b", t.i32)]);
  const cell = m.global("state", t.cell(counts, "readwrite", "vue-reactive"));
  const state = b.reactiveValue(k.global(cell), SPAN);
  const count = b.keyedField(state, b.enumLit(t.internEnum(["a", "b"]), "b", SPAN), SPAN);
  expect<HirExpr | null>(placeRoot(count)).toBe(state);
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
