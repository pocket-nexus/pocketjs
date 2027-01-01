import type { HirExpr, HirSwitchClause } from "../../../microts/compiler/hir/nodes.ts";
import type { DefId, ModuleId, TyId } from "../../../microts/compiler/support/ids.ts";
import { field, literals, object, optional, variant } from "../types/helpers.ts";
import { type FnKit, Kit, type ModuleKit, type Sample, SPAN } from "./kit.ts";

/**
 * References to objects, nested functions, unreachable code, the narrowings of `as` and an
 * import cycle: the core forms whose meaning is JavaScript's and not that of a tree of
 * values. Every exported function is one group.
 */
export function languageForms(): Sample {
  const k = new Kit("solid");
  const { t, b } = k;
  const parity = parityModules(k);
  const m = k.module("language");

  // const totals: Record<Phase, i32> = { idle: 0, busy: 0, done: 0 };
  const phase = t.internEnum(["idle", "busy", "done"], "Phase");
  const totalsTy = object(t, [field("idle", t.i32), field("busy", t.i32), field("done", t.i32)], "Totals");
  const totals = m.global("totals", totalsTy);

  // export function tally(phase: Phase): i32 { totals[phase] += 1; return totals[phase]; }
  m.fn("tally", { exported: true, params: [["phase", t.enumOf(phase)]], ret: t.i32 }, (f, key) => {
    const total = () => b.keyedField(k.global(totals), k.local(key), SPAN);
    f.do(k.set(total(), k.i32(1), "add"));
    f.return(total());
  });

  // The labels cover the type, so control does not reach the end of the function.
  m.fn("glyph", { exported: true, params: [["phase", t.enumOf(phase)]], ret: t.str }, (f, key) => {
    const label = (value: string) => b.enumLit(phase, value, SPAN);
    const clauses = [clause(f, [label("idle")], () => f.return(k.str("-"))), clause(f, [label("busy"), label("done")], () => f.return(k.str("+")))];
    f.add(b.stmt("switch", { scrutinee: k.local(key), clauses, exhaustive: true }, SPAN));
  });

  figures(k, m);
  aliases(k, m);
  nestedFunctions(k, m);
  narrowings(k, m, t.enumOf(phase));
  optionalCall(k, m);
  m.fn("parity", { exported: true, params: [["n", t.i32]], ret: t.bool }, (f, n) => f.return(k.call(k.fnRef(parity.isEven), k.local(n))));

  m.finish((f) => f.add(b.globalInit(totals, k.object(totalsTy, { idle: k.i32(0), busy: k.i32(0), done: k.i32(0) }), SPAN)), [parity.even]);
  return k.sample("language-forms", { kind: "headless", module: m.id });
}

function clause(f: FnKit, tests: readonly HirExpr[], body: () => void): HirSwitchClause {
  return { tests, isDefault: tests.length === 0, body: f.block(body), fallsThrough: false, span: SPAN };
}

/** Two modules that import each other. The importer of the cycle loads "even", which loads "odd", so "odd" is evaluated first. */
function parityModules(k: Kit): { readonly even: ModuleId; readonly isEven: DefId } {
  const { t } = k;
  const spec = { exported: true, params: [["n", t.i32]], ret: t.bool } as const;
  const odd = k.module("odd");
  const even = k.module("even");
  const isOdd = odd.declare("isOdd", spec);
  const isEven = even.declare("isEven", spec);
  /** `return n === 0 ? atZero : other(n - 1)`. */
  const define = (id: DefId, module: ModuleId, atZero: boolean, other: DefId) =>
    k.define(id, module, spec.params, null, (f, n) => {
      const rest = k.call(k.fnRef(other), k.bin("sub", k.local(n), k.i32(1)));
      f.return(k.cond(k.bin("eq", k.local(n), k.i32(0)), k.b.bool(atZero, SPAN), rest));
    });
  define(isOdd, odd.id, false, isEven);
  define(isEven, even.id, true, isOdd);
  odd.finish(undefined, [even.id]);
  even.finish(undefined, [odd.id]);
  return { even: even.id, isEven };
}

/** A switch over the discriminant of a union whose default clause is unreachable. */
function figures(k: Kit, m: ModuleKit): void {
  const { t, b } = k;
  const circle = variant(t, "circle", field("radius", t.i32));
  const square = variant(t, "square", field("side", t.i32));
  const figure = t.unionOf(t.internUnion("kind", [circle, square], "Figure"));
  const kind = t.internEnum(["circle", "square"]);

  // function unexpected(value: never): never { throw new Error("unexpected value"); }
  const unexpected = m.fn("unexpected", { params: [["value", t.never]], ret: t.never }, (f) => f.add(b.throw(k.str("unexpected value"), SPAN)));

  const area = m.fn("area", { params: [["figure", figure]], ret: t.i32 }, (f, shape) => {
    const member = (of: typeof circle) => b.narrow("variant", "flow", k.local(shape), t.object(of.shape));
    const clauses = [
      clause(f, [b.enumLit(kind, "circle", SPAN)], () => f.return(k.field(member(circle), "radius"))),
      clause(f, [b.enumLit(kind, "square", SPAN)], () => f.return(k.field(member(square), "side"))),
      // return unexpected(figure);
      clause(f, [], () => f.return(b.coerce("from-never", k.call(k.fnRef(unexpected), b.narrow("never", "flow", k.local(shape), t.never)), t.i32))),
    ];
    const scrutinee = b.expr("field", { object: k.local(shape), name: "kind" }, t.enumOf(kind), SPAN);
    f.add(b.stmt("switch", { scrutinee, clauses, exhaustive: true }, SPAN));
  });

  m.fn("areas", { exported: true, ret: t.i32 }, (f) => {
    const literal = k.object(t.object(square.shape), { kind: b.enumLit(t.internEnum(["square"]), "square", SPAN), side: k.i32(3) });
    f.return(k.call(k.fnRef(area), b.coerce("variant-to-union", literal, figure)));
  });
}

/** Writes through a `const` object, a local that names an array element, and a loop variable. */
function aliases(k: Kit, m: ModuleKit): void {
  const { t, b } = k;
  const point = object(t, [field("x", t.i32), field("y", t.i32)], "Position");
  m.fn("aliases", { exported: true, params: [["points", t.array(point)]], ret: t.i32 }, (f, points) => {
    const cursor = f.const("cursor", k.object(point, { x: k.i32(0), y: k.i32(0) }));
    f.do(k.set(k.field(k.local(cursor), "x"), k.i32(2)));
    f.do(k.set(b.indexTarget(k.local(points), k.i32(1), SPAN), k.object(point, { x: k.field(k.local(cursor), "x"), y: k.i32(1) })));

    // const first = points[0]; if (first !== undefined) first.x = 9;
    const first = f.const("first", k.index(k.local(points), k.i32(0)));
    const write = f.block(() => f.do(k.set(k.field(k.present(k.local(first)), "x"), k.i32(9))));
    f.add(b.stmt("if", { cond: k.isSome(k.local(first)), then: write, else: null }, SPAN));

    const each = f.local("each", point, "binder");
    f.add(b.stmt("forOf", { binder: each, iterable: k.local(points), body: f.block(() => f.do(k.set(k.field(k.local(each), "y"), k.i32(1), "add"))) }, SPAN));

    const pair = f.const("pair", b.expr("array", { parts: [{ kind: "item", value: k.i32(4) }, { kind: "item", value: k.i32(5) }] }, t.fixed(t.i32, 2), SPAN));
    // return (points[0]?.x ?? 0) + pair[1];
    const binder = f.local("value", point, "binder");
    const x = b.optChain(k.index(k.local(points), k.i32(0)), binder, k.field(k.local(binder), "x"), SPAN);
    f.return(k.bin("add", k.coalesce(x, k.i32(0)), k.index(k.local(pair), k.i32(1))));
  });
}

/** Function declarations inside a function: every reference, also their own, is a `lambda` node. */
function nestedFunctions(k: Kit, m: ModuleKit): void {
  const { t } = k;
  m.fn("nestedFunctions", { exported: true, params: [["scores", t.array(t.i32)], ["labels", t.array(t.str)]], ret: t.str }, (f, scores, labels) => {
    // function nth<T>(items: T[], at: i32, fallback: T): T {
    //   return at < 0 ? fallback : (items[at] ?? nth(items, at - 1, fallback));
    // }
    const nth = k.generic(
      m.id,
      f.id,
      "nth",
      (T) => ({ params: [["items", t.array(T)], ["at", t.i32], ["fallback", T]], ret: T }),
      (g, T, items, at, fallback) => {
        const before = k.call(k.lambda(g.id, T), k.local(items), k.bin("sub", k.local(at), k.i32(1)), k.local(fallback));
        g.return(k.cond(k.bin("lt", k.local(at), k.i32(0)), k.local(fallback), k.coalesce(k.index(k.local(items), k.local(at)), before)));
      },
    );
    const text = f.var("text", k.str(""));
    // function count(n: i32): void { if (n > 0) { text += n; count(n - 1); } }
    const count = f.fn("count", { params: [["n", t.i32]] }, (g, n) => {
      const more = g.block(() => {
        g.do(k.set(k.local(text), k.local(n), "concat"));
        g.do(k.call(k.lambda(g.id), k.bin("sub", k.local(n), k.i32(1))));
      });
      g.add(k.b.stmt("if", { cond: k.bin("gt", k.local(n), k.i32(0)), then: more, else: null }, SPAN));
    });
    f.do(k.call(k.lambda(count), k.i32(3)));
    f.do(k.call(k.lambda(count), k.call(k.lambda(nth, t.i32), k.local(scores), k.i32(4), k.i32(0))));
    f.return(k.text(k.local(text), " ", k.call(k.lambda(nth, t.str), k.local(labels), k.i32(2), k.str("none"))));
  });
}

/** `value as Kind` for a string and an integer, and a filter with a type predicate. */
function narrowings(k: Kit, m: ModuleKit, phase: TyId): void {
  const { t, b } = k;
  const turn = literals(t, 0, 1, 2);
  const name = t.option(t.str);
  m.fn("narrowings", { exported: true, params: [["text", t.str], ["step", t.i32], ["names", t.array(name)]], ret: t.str }, (f, text, step, names) => {
    const named = f.const("named", b.narrow("str-to-enum", "assert", k.local(text), phase));
    const remainder = b.expr("intrinsic", { op: "num.imod", typeArgs: [], args: [k.local(step), k.i32(3)] }, t.i32, SPAN);
    const quarter = f.const("quarter", b.narrow("int-to-enum", "assert", remainder, turn));
    // const known = names.filter((name) => name !== undefined);
    const isKnown = f.arrow("isKnown", [["name", name]], t.bool, (_, value) => k.isSome(k.local(value)));
    const filtered = b.expr("intrinsic", { op: "arr.filter", typeArgs: [name], args: [k.local(names), isKnown] }, t.array(name), SPAN);
    const known = f.const("known", b.narrow("map-array", "flow", filtered, t.array(t.str)));
    f.return(k.text(k.local(named), k.local(quarter), k.length(k.local(known))));
  });
}

/** `listener.done?.(total)`: an optional chain without a value. */
function optionalCall(k: Kit, m: ModuleKit): void {
  const { t, b } = k;
  const done = t.fn([t.i32], t.unit);
  const listener = object(t, [optional("done", done)], "Listener");
  const notify = m.fn("notify", { params: [["listener", listener], ["total", t.i32]] }, (f, target, total) => {
    const binder = f.local("done", done, "binder");
    f.do(b.optChain(k.field(k.local(target), "done"), binder, k.call(k.local(binder), k.local(total)), SPAN));
  });
  m.fn("optionalCall", { exported: true }, (f) => {
    const report = f.lambda("report", { params: [["total", t.i32]] }, (g, total) => g.do(k.log("done ", k.local(total))));
    f.do(k.call(k.fnRef(notify), k.object(listener, { done: k.some(report) }), k.i32(3)));
  });
}
