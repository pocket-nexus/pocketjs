// The closure classes: which locations of function type share one sum type, its members, and
// what an indirect call can reach.

import { describe, expect, test } from "bun:test";
import type { ClosureLocation } from "../../../microts/compiler/analysis/closure-facts.ts";
import type { HirExpr } from "../../../microts/compiler/hir/nodes.ts";
import type { ClosureId } from "../../../microts/compiler/support/ids.ts";
import { expectKind } from "../../../microts/compiler/types/ty.ts";
import { SPAN } from "../hir/kit.ts";
import { field, object, optional, recursive, variant } from "../types/helpers.ts";
import { type Analysis, analyseModule, type ClosureModule, treeText } from "./closures-kit.ts";

/** The classes inside the type of a location, each as the names of its members. */
function tree(a: Analysis, location: ClosureLocation): string {
  return treeText(a.facts.classesAt(location), (id: ClosureId) => `{${a.members(id).join(", ")}}`);
}

const local = (a: Analysis, name: string): string => tree(a, { kind: "local", local: a.local(name) });

/** One function without parameters; returns what the body returns. */
function main<T>(build: (m: ClosureModule, f: Parameters<ClosureModule["read"]>[0]) => T): readonly [Analysis, T] {
  return analyseModule((m) => {
    let handle: { readonly value: T } | undefined;
    m.fn("main", {}, (f) => {
      handle = { value: build(m, f) };
    });
    if (handle === undefined) throw new Error("the body was not built");
    return handle.value;
  });
}

describe("flows", () => {
  test("an array of functions is one class; separate arrays are separate classes", () => {
    const [a, call] = main((m, f) => {
      const { k } = m;
      const steps = f.const("steps", k.array(m.step, m.increment(f, "a"), m.increment(f, "b")));
      f.do(m.push(steps, m.increment(f, "c")));
      f.const("others", k.array(m.step, m.increment(f, "d")));
      const first = f.const("first", k.index(k.local(steps), k.i32(0)));
      const call = k.call(k.present(k.local(first)), k.i32(1));
      f.do(call);
      return call;
    });
    expect([local(a, "steps"), local(a, "others"), local(a, "first")]).toEqual(["[{a, b, c}]", "[{d}]", "[{a, b, c}]"]);
    expect(a.callee(call)).toBe("class {a, b, c}");
    expect(a.names(a.facts.targets(a.facts.callee(call.id)))).toEqual(["a", "b", "c"]);
  });

  test("a field belongs to the shape: every object of it shares the class", () => {
    const [a, { call, shape }] = main((m, f) => {
      const { k } = m;
      const task = object(k.t, [field("name", k.t.str), field("run", m.step), optional("done", m.step)]);
      const one = f.const("one", k.object(task, { name: k.str("x"), run: m.increment(f, "a") }));
      f.const("two", k.object(task, { name: k.str("y"), run: m.increment(f, "b"), done: k.some(m.increment(f, "c")) }));
      f.do(k.set(k.field(k.local(one), "done"), k.some(m.increment(f, "d"))));
      const call = k.call(k.field(k.local(one), "run"), k.i32(1));
      f.do(call);
      return { call, shape: expectKind(k.t.get(task), "object").shape };
    });
    expect(a.callee(call)).toBe("class {a, b}");
    expect(tree(a, { kind: "field", shape, name: "done" })).toBe("[{c, d}]");
    expect(local(a, "one")).toBe("-");
    const path = [{ kind: "field", shape, name: "done" }, { kind: "inner" }] as const;
    expect(a.members(a.facts.classAt({ kind: "local", local: a.local("one") }, path))).toEqual(["c", "d"]);
  });

  test("a conditional and an assignment merge the classes of both sides", () => {
    const [a] = main((m, f) => {
      const { k } = m;
      const x = f.var("x", m.increment(f, "a"));
      const y = f.var("y", m.increment(f, "b"));
      f.var("z", m.increment(f, "c"));
      f.var("picked", k.cond(k.b.bool(true, SPAN), k.local(x), k.local(y)));
      f.do(k.set(k.local(x), m.increment(f, "d")));
    });
    expect(["x", "y", "picked", "z"].map((name) => local(a, name))).toEqual(["{a, b, d}", "{a, b, d}", "{a, b, d}", "{c}"]);
  });

  test("the result of a function, and the parameters and results inside a function type", () => {
    const [a, calls] = analyseModule((m) => {
      const { k } = m;
      const { t } = k;
      const maker = t.fn([m.step], m.step);
      const choose = m.fn("choose", { ret: maker }, (f) => {
        f.return(f.arrow("wrap", [["inner", m.step]], m.step, (g, inner) => g.arrow("wrapped", [["n", t.i32]], t.i32, (_, n) => k.call(k.local(inner), k.local(n)))));
      });
      const calls: HirExpr[] = [];
      m.fn("main", {}, (f) => {
        const make = f.const("make", k.call(k.fnRef(choose)));
        const made = f.const("made", k.call(k.local(make), m.increment(f, "given")));
        calls.push(k.call(k.local(made), k.i32(1)));
        f.do(calls[0]!);
      });
      return calls;
    });
    expect(tree(a, { kind: "result", fn: a.def("choose") })).toBe("{wrap}");
    const at = { kind: "local", local: a.local("make") } as const;
    expect(a.members(a.facts.classAt(at, [{ kind: "param", index: 0 }]))).toEqual(["given"]);
    expect(a.members(a.facts.classAt(at, [{ kind: "result" }]))).toEqual(["wrapped"]);
    expect([local(a, "inner"), local(a, "made")]).toEqual(["{given}", "{wrapped}"]);
    expect(a.lambda("wrapped")).toBe("escaping [inner: copy]");
    expect(calls.map(a.callee)).toEqual(["class {wrapped}"]);
  });

  test("static functions bound to one parameter share the classes of its signature without being members", () => {
    const [a] = analyseModule((m) => {
      const { k } = m;
      const { t } = k;
      const consumer = t.fn([m.step], t.i32);
      const use = m.fn("use", { params: [["consume", consumer]], ret: t.i32 }, (f, consume) => f.return(k.call(k.local(consume), m.increment(f, "given"))));
      m.fn("main", {}, (f) => {
        const call = (name: string, param: string) => k.call(k.fnRef(use), f.arrow(name, [[param, m.step]], t.i32, (_, p) => k.call(k.local(p), k.i32(1))));
        f.do(call("one", "p"));
        f.do(call("two", "q"));
      });
    });
    expect([a.lambda("one"), a.lambda("two"), a.lambda("given")]).toEqual(["static []", "static []", "escaping []"]);
    expect([local(a, "consume"), local(a, "p"), local(a, "q")]).toEqual(["{}", "{given}", "{given}"]);
  });

  test("coercions relate the functions inside two types", () => {
    const [a, { wide, circle }] = main((m, f) => {
      const { k } = m;
      const { t, b } = k;
      const narrow = object(t, [field("name", t.str), field("run", m.step)]);
      const wide = object(t, [field("run", m.step)]);
      const full = f.const("full", k.object(narrow, { name: k.str("x"), run: m.increment(f, "a") }));
      f.const("cut", b.coerce("widen-object", k.local(full), wide));
      f.const("direct", k.object(wide, { run: m.increment(f, "b") }));
      const pair = f.const("pair", b.expr("tuple", { elems: [m.increment(f, "c"), k.i32(1)] }, t.tuple([m.step, t.i32]), SPAN));
      f.const("lifted", b.coerce("map-tuple", k.local(pair), t.tuple([t.option(m.step), t.i32])));
      const circle = variant(t, "circle", field("draw", m.step));
      const figure = t.unionOf(t.internUnion("kind", [circle, variant(t, "square", field("draw", m.step))]));
      const literal = k.object(t.object(circle.shape), { kind: b.enumLit(t.internEnum(["circle"]), "circle", SPAN), draw: m.increment(f, "d") });
      const shape = f.const("figure", b.coerce("variant-to-union", literal, figure));
      f.const("draw", b.expr("field", { object: k.local(shape), name: "draw" }, m.step, SPAN));
      return { wide: expectKind(t.get(wide), "object").shape, circle: circle.shape };
    });
    expect(tree(a, { kind: "field", shape: wide, name: "run" })).toBe("{a, b}");
    expect([local(a, "pair"), local(a, "lifted")]).toEqual(["({c}, -)", "([{c}], -)"]);
    expect([local(a, "draw"), tree(a, { kind: "field", shape: circle, name: "draw" })]).toEqual(["{d}", "{d}"]);
  });

  test("elements move through intrinsics, callbacks and loops", () => {
    const [a, call] = main((m, f) => {
      const { k } = m;
      const { t } = k;
      const steps = f.const("steps", k.array(m.step, m.increment(f, "a")));
      const add = f.arrow("makeStep", [["n", t.i32]], m.step, (g, n) => g.arrow("made", [["x", t.i32]], t.i32, (_, x) => k.bin("add", k.local(x), k.local(n))));
      const made = f.const("madeSteps", m.intrinsic("arr.map", t.array(m.step), k.array(t.i32, k.i32(1)), add));
      f.const("joined", m.intrinsic("arr.concat", t.array(m.step), k.local(steps), k.local(made)));
      let call: HirExpr | undefined;
      f.add(
        m.forOf(f, "each", k.local(made), m.step, (each) => {
          call = k.call(k.local(each), k.i32(1));
          f.do(call);
        }),
      );
      const keep = f.arrow("keep", [["candidate", m.step]], t.bool, (_, c) => k.bin("lt", k.call(k.local(c), k.i32(1)), k.i32(2)));
      f.const("found", m.intrinsic("arr.find", t.option(m.step), k.array(m.step, m.increment(f, "z")), keep));
      return call;
    });
    expect(["steps", "madeSteps", "joined", "each"].map((name) => local(a, name))).toEqual(["[{a, made}]", "[{a, made}]", "[{a, made}]", "{a, made}"]);
    expect([local(a, "candidate"), local(a, "found")]).toEqual(["{z}", "[{z}]"]);
    expect(call && a.callee(call)).toBe("class {a, made}");
  });

  test("a recursive shape", () => {
    const [a, shape] = main((m, f) => {
      const { k } = m;
      const node = recursive(k.t, "Node", (self) => [field("run", m.step), optional("next", self)]);
      const last = k.object(node, { run: m.increment(f, "a") });
      f.const("list", k.object(node, { run: m.increment(f, "b"), next: k.some(last) }));
      return expectKind(k.t.get(node), "object").shape;
    });
    expect(tree(a, { kind: "field", shape, name: "run" })).toBe("{a, b}");
  });
});

describe("members and callees", () => {
  test("a function, a method and a lambda can be members of one class", () => {
    const [a, { calls, method }] = analyseModule((m) => {
      const { k } = m;
      const { t } = k;
      const box = object(t, [field("size", t.i32)], "Box");
      const params = [["self", box]] as const;
      const measure = m.fn("Box.measure", { role: "method", params, ret: t.i32 }, (f, self) => f.return(k.field(k.local(self), "size")));
      const zero = m.fn("zero", { params: [["box", box]], ret: t.i32 }, (f) => f.return(k.i32(0)));
      const calls: HirExpr[] = [];
      m.fn("main", {}, (f) => {
        const value = f.const("value", k.object(box, { size: k.i32(3) }));
        const how = f.var("how", k.fnRef(measure));
        f.do(k.set(k.local(how), k.fnRef(zero)));
        f.do(k.set(k.local(how), f.arrow("one", [["b", box]], t.i32, () => k.i32(1))));
        calls.push(k.call(k.local(how), k.local(value)), k.call(k.fnRef(measure), k.local(value)));
        calls.forEach((call) => f.do(call));
      });
      return { calls, method: measure };
    });
    expect(calls.map(a.callee)).toEqual(["class {Box.measure, zero, one}", "direct Box.measure"]);
    const callee = a.facts.callee(calls[0]!.id);
    expect(callee.kind === "class" && a.facts.classes.get(callee.class).members.map(({ kind }) => kind)).toEqual(["function", "function", "lambda"]);
    expect(a.facts.targets(a.facts.callee(calls[1]!.id))).toEqual([method]);
  });

  test("a function value at a callback position is called through its class, a function by its definition", () => {
    const [a, { named, held }] = main((m, f) => {
      const { k } = m;
      const { t } = k;
      const items = f.const("items", k.array(t.i32, k.i32(1)));
      const double = f.fn("double", { params: [["n", t.i32]], ret: t.i32 }, (g, n) => g.return(k.local(n)));
      const map = (fn: HirExpr) => m.intrinsic("arr.map", t.array(t.i32), k.local(items), fn);
      const named = [map(k.lambda(double)), map(k.lambda(double))];
      const step = f.var("heldStep", m.increment(f, "a"));
      const held = map(k.local(step));
      for (const expr of [...named, held]) f.do(expr);
      return { named, held };
    });
    expect(a.lambda("double")).toBe("static []");
    for (const expr of named) expect(a.facts.callback(expr.id, 1)).toEqual({ kind: "direct", def: a.def("double") });
    expect(a.names(a.facts.targets(a.facts.callback(held.id, 1)))).toEqual(["a"]);
  });

  test("a function whose parameter a callback fills gets values at it", () => {
    const [a] = analyseModule((m) => {
      const { k } = m;
      const { t } = k;
      const run = m.fn("run", { params: [["step", m.step]], ret: t.i32 }, (f, step) => f.return(k.call(k.local(step), k.i32(1))));
      m.fn("main", {}, (f) => {
        f.do(k.call(k.fnRef(run), m.increment(f, "bound")));
        f.do(m.intrinsic("arr.map", t.array(t.i32), k.array(m.step, m.increment(f, "element")), k.fnRef(run)));
      });
    });
    const facts = a.facts.staticParam(a.local("step"));
    expect(facts && { ...facts, bindings: a.names(facts.bindings) }).toEqual({ param: a.local("step"), bindings: ["bound"], dynamic: true });
    expect(local(a, "step")).toBe("{element}");
  });

  test("only classes with a closure of own state are called through a mutable reference", () => {
    const [a] = main((m, f) => {
      const { k } = m;
      const count = f.var("count", k.i32(0));
      const next = f.lambda("next", { ret: k.t.i32 }, (g) => {
        g.do(k.set(k.local(count), k.i32(1), "add"));
        g.return(k.local(count));
      });
      f.const("counters", k.array(m.reader, next, m.read(f, "fixed", f.const("size", k.i32(3)))));
      f.const("plain", k.array(m.step, m.increment(f, "a")));
    });
    const own = [...a.facts.classes].filter((c) => c.ownState);
    expect(own.map((c) => a.members(c.id))).toEqual([["next", "fixed"]]);
  });

  test("the numbering of classes and the facts do not depend on the run", () => {
    const build = () =>
      main((m, f) => {
        f.const("steps", m.k.array(m.step, m.increment(f, "a"), m.increment(f, "b")));
      })[0];
    const [first, second] = [build(), build()];
    expect([...first.facts.classes]).toEqual([...second.facts.classes]);
    expect([...first.facts.classes].map(({ id }) => Number(id))).toEqual([...first.facts.classes.ids()].map(Number));
  });
});
