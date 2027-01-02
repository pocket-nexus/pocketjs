// The printed form of single nodes, and the check that the text tells any two nodes apart.

import { expect, test } from "bun:test";
import type { HirExpr, HirFnDef } from "../../../microts/compiler/hir/nodes.ts";
import type { HostAttr } from "../../../microts/compiler/hir/ops-view.ts";
import { printDef, printExpr, printStmt } from "../../../microts/compiler/hir/print.ts";
import { type DefId, idOf, type LocalId } from "../../../microts/compiler/support/ids.ts";
import { field } from "../types/helpers.ts";
import { classAttr, eventAttr, Kit, propAttr, SPAN, styleAttr, styleProp, styleSpread } from "./kit.ts";
import { isExpr, isRecord, nestedExprs } from "./reflect.ts";
import { allSamples, counter } from "./samples.ts";

test("operators are parenthesised where their order would be lost", () => {
  const k = new Kit("solid");
  const { t, b } = k;
  const m = k.module("m");
  const g = m.global("g", t.i32, { mutable: true });
  const weird = t.internShape([field("a-b", t.i32)]);
  const x = () => k.global(g);
  const sum = () => k.bin("add", x(), k.i32(1));
  const shape = b.expr("object", { shape: weird, parts: [{ kind: "field", name: "a-b", value: x(), span: SPAN }] }, t.object(weird), SPAN);
  const cases: [HirExpr, string][] = [
    [k.bin("mul", sum(), x()), "(g@1 + 1) * g@1"],
    [k.bin("ushr", x(), k.i32(3)), "g@1 >>> 3"],
    [b.unary("neg", k.i32(5), SPAN), "-(5)"],
    [k.i32(-5), "-5"],
    [b.unary("neg", b.unary("neg", x(), SPAN), SPAN), "-(-g@1)"],
    [b.unary("bitNot", sum(), SPAN), "~(g@1 + 1)"],
    [b.assign(x(), "coalesce", x(), SPAN), "g@1 ??= g@1"],
    [b.assign(x(), "concat", sum(), SPAN), "g@1 ++= (g@1 + 1)"],
    [k.not(k.isSome(x())), "!(isSome g@1)"],
    [b.expr("keyedField", { object: x(), key: sum() }, t.i32, SPAN), "g@1.[g@1 + 1]"],
    [b.expr("field", { object: shape, name: "a-b" }, t.i32, SPAN), '{ "a-b": g@1 }["a-b"]'],
    [k.f32(2), "2.0"],
    [k.f32(-0), "-0.0"],
    [k.f32(1e30), "1e+30"],
    [k.str('a"\n'), '"a\\"\\n"'],
    [k.text("`", x(), "${\n"), "`\\`${g@1}\\${\\n`"],
    [b.expr("array", { parts: [] }, t.array(t.i32), SPAN), "[]"],
  ];
  const init = b.globalInit(g, k.i32(0), SPAN);
  m.finish();
  const program = b.finish({ kind: "headless", module: m.id });
  for (const [expr, text] of cases) expect(printExpr(program, t, expr)).toBe(text);
  expect(printStmt(program, t, init)).toBe("init g@1 = 0");
});

test("when a value is evaluated is part of its text", () => {
  const k = new Kit("solid");
  const { t, b } = k;
  const { view } = t;
  const m = k.module("m");
  const symbol = m.global("KEY", t.str);
  const x = () => k.i32(1);
  const element = (attr: HostAttr) => b.expr("solid.element", { element: "View", attrs: [attr], children: [] }, view, SPAN);
  const prop = (bound: boolean) => b.expr("vue.slotOutlet", { name: "s", props: [{ kind: "prop", name: "p", value: x(), bound, span: SPAN }], fallback: null }, view, SPAN);
  const getter = (on: boolean) => b.expr("solid.component", { callee: x(), props: [{ kind: "prop", name: "p", value: x(), getter: on, span: SPAN }] }, view, SPAN);
  const cases: [HirExpr, string][] = [
    [element(classAttr(x())), "solid.element<View>({ class: 1 })"],
    [element(classAttr(x(), true)), "solid.element<View>({ bind class: 1 })"],
    [element(propAttr("src", x())), "solid.element<View>({ src: 1 })"],
    [element(propAttr("src", x(), true)), "solid.element<View>({ bind src: 1 })"],
    [element(eventAttr("press", x())), "solid.element<View>({ @press: 1 })"],
    [element(eventAttr("press", x(), true)), "solid.element<View>({ bind @press: 1 })"],
    [element(styleAttr(styleProp("gap", x()))), "solid.element<View>({ style: { gap: 1 } })"],
    [element(styleAttr(styleProp("gap", x(), true))), "solid.element<View>({ style: { bind gap: 1 } })"],
    [element(styleAttr(styleSpread(x()))), "solid.element<View>({ style: { ...1 } })"],
    [element(styleAttr(styleSpread(x(), true))), "solid.element<View>({ style: { bind ...1 } })"],
    [b.expr("solid.insert", { value: x(), bound: false }, view, SPAN), "solid.insert(1)"],
    [b.expr("solid.insert", { value: x(), bound: true }, view, SPAN), "solid.insert<bound>(1)"],
    [prop(false), 'vue.slotOutlet("s", { p: 1 })'],
    [prop(true), 'vue.slotOutlet("s", { bind p: 1 })'],
    [getter(false), "solid.component(1, { p: 1 })"],
    [getter(true), "solid.component(1, { get p: 1 })"],
    [b.expr("vue.inject", { key: { kind: "symbol", def: symbol }, default: null }, t.str, SPAN), "vue.inject<KEY@1>()"],
    [b.expr("vue.inject", { key: { kind: "name", name: "KEY" }, default: null }, t.str, SPAN), 'vue.inject<"KEY">()'],
  ];
  m.finish();
  const program = b.finish({ kind: "headless", module: m.id });
  for (const [expr, text] of cases) expect(printExpr(program, t, expr)).toBe(text);
});

test("an id outside its table is printed, not thrown on", () => {
  const { program, types } = counter();
  const base = { id: idOf<HirExpr["id"]>(0), ty: types.i32, span: SPAN };
  expect(printExpr(program, types, { ...base, kind: "local", local: idOf<LocalId>(99) })).toBe("?#99");
  expect(printExpr(program, types, { ...base, kind: "global", def: idOf<DefId>(99) })).toBe("?@99");
});

// ------------------------------------------------------------------------------------
// Every field is part of the text
// ------------------------------------------------------------------------------------

interface Mutant {
  /** The path of the changed field, such as `solid.element.attrs.0.bound`. */
  readonly path: string;
  readonly value: unknown;
}

/** Fields that name a node or its place, by which two nodes may differ and have the same text. */
const UNPRINTED: ReadonlySet<string> = new Set(["id", "kind", "span"]);

/**
 * The copies of a node that differ from it in one field. A nested expression is one
 * value: it is replaced as a whole and its own fields are not changed.
 */
class Mutator {
  /** The values of each field in the nodes of all samples, by kind and name. */
  private readonly seen = new Map<string, Set<unknown>>();

  /** An id means something in the tables of `own` only, so `foreign` nodes give their names and absences. */
  constructor(own: readonly (HirExpr | HirFnDef)[], foreign: readonly (HirExpr | HirFnDef)[], private readonly other: HirExpr) {
    for (const node of own) this.record({ ...node }, "", true);
    for (const node of foreign) this.record({ ...node }, "", false);
  }

  *node(node: Readonly<Record<string, unknown>>, owner: string, omit: readonly string[]): Generator<Mutant> {
    const kind = kindOf(node, owner);
    for (const [name, part] of Object.entries(node)) {
      if (UNPRINTED.has(name) || omit.includes(name)) continue;
      for (const { path, value } of this.part(part, `${kind}.${name}`)) yield { path, value: { ...node, [name]: value } };
    }
  }

  private *part(value: unknown, path: string): Generator<Mutant> {
    if (isExpr(value)) {
      yield { path, value: this.other };
    } else if (Array.isArray(value)) {
      if (value.length > 0) yield { path: `${path}.length`, value: value.slice(0, -1) };
      for (const [i, item] of value.entries()) {
        for (const mutant of this.part(item, path)) yield { path: mutant.path, value: value.map((old: unknown, j) => (j === i ? mutant.value : old)) };
      }
    } else if (isRecord(value)) {
      yield* this.node(value, path, []);
    } else if (typeof value === "boolean") {
      yield { path, value: !value };
    } else if (typeof value === "bigint") {
      yield { path, value: value + 1n };
    } else if (typeof value === "number") {
      // An id becomes a neighbour in its table.
      yield { path, value: value > 0 ? value - 1 : value + 1 };
    }
    // Absence, and the names of operators and modes: the values the field has elsewhere.
    for (const seen of this.seen.get(path) ?? []) {
      if (seen !== value && (value === null || seen === null || typeof value === "string")) yield { path, value: seen };
    }
  }

  private record(node: Readonly<Record<string, unknown>>, owner: string, own: boolean): void {
    const kind = kindOf(node, owner);
    for (const [name, part] of Object.entries(node)) {
      const path = `${kind}.${name}`;
      const values = this.seen.get(path) ?? new Set();
      if (own || part === null || typeof part === "string") this.seen.set(path, values.add(part));
      for (const item of Array.isArray(part) ? part : [part]) if (isRecord(item) && !isExpr(item)) this.record(item, path, own);
    }
  }
}

/** A part without a kind of its own is named by the field that holds it. */
function kindOf(node: Readonly<Record<string, unknown>>, owner: string): string {
  return typeof node["kind"] === "string" ? node["kind"] : owner;
}

function isFn(value: unknown): value is HirFnDef {
  return isRecord(value) && value["kind"] === "fn";
}

test("two nodes that differ in one field have different texts", () => {
  const samples = allSamples();
  const contents = samples.map(({ program }) => {
    const fns = [...program.defs].filter(isFn);
    return { fns, exprs: fns.flatMap((fn) => nestedExprs(fn)) };
  });
  const nodes = contents.flatMap(({ fns, exprs }) => [...fns, ...exprs]);
  const same = new Set<string>();
  let count = 0;
  for (const [i, { program, types }] of samples.entries()) {
    const { fns, exprs } = contents[i] ?? { fns: [], exprs: [] };
    const other: HirExpr = { id: idOf<HirExpr["id"]>(0), ty: types.str, span: SPAN, kind: "literal", value: { kind: "str", value: "another value" } };
    const mutator = new Mutator([...fns, ...exprs], nodes, other);
    const check = (node: HirExpr | HirFnDef, omit: readonly string[], print: (node: unknown) => string) => {
      const before = print(node);
      for (const { path, value } of mutator.node({ ...node }, "", omit)) {
        count++;
        if (print(value) === before) same.add(path);
      }
    };
    for (const expr of exprs) {
      for (const [options, omit] of [[{}, ["ty"]], [{ types: "all" }, []]] as const) {
        check(expr, omit, (node) => (isExpr(node) ? printExpr(program, types, node, options) : "not an expression"));
      }
    }
    for (const fn of fns) {
      // The module of a function is the block it is printed in.
      check(fn, ["module"], (node) => {
        const defs = program.defs.map((def) => (def.id === fn.id && isFn(node) ? node : def));
        return printDef({ ...program, defs }, types, fn.id);
      });
    }
  }
  expect([...same]).toEqual([]);
  expect(count).toBeGreaterThan(5000);
});
