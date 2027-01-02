// Which function values have no run-time value: inline and static lambdas, non-escaping
// parameters and the functions bound to them.

import { describe, expect, test } from "bun:test";
import type { HirExpr } from "../../../microts/compiler/hir/nodes.ts";
import { type DefId, type FileId, idOf } from "../../../microts/compiler/support/ids.ts";
import { type FnKit, Kit, SPAN } from "../hir/kit.ts";
import { field, object } from "../types/helpers.ts";
import { type Analysis, analyse, analyseModule, type ClosureModule } from "./closures-kit.ts";

/** `function apply(value, step) { return step(value) }`, and the call in it. */
function apply(m: ClosureModule, name = "apply", param = "step"): { readonly def: DefId; readonly call: () => HirExpr } {
  const { k } = m;
  let call: HirExpr | undefined;
  const def = m.fn(name, { params: [["v", k.t.i32], [param, m.step]], ret: k.t.i32 }, (f, v, s) => {
    call = k.call(k.local(s), k.local(v));
    f.return(call);
  });
  return {
    def,
    call: () => {
      if (call === undefined) throw new Error("the body was not built");
      return call;
    },
  };
}

function param(a: Analysis, name: string): { readonly bindings: readonly string[]; readonly dynamic: boolean } | null {
  const facts = a.facts.staticParam(a.local(name));
  return facts === null ? null : { bindings: a.names(facts.bindings), dynamic: facts.dynamic };
}

describe("kinds", () => {
  test("a lambda at a callback position is inline, and its captures are the variables", () => {
    const [a, each] = analyseModule((m) => {
      const { k } = m;
      let each: HirExpr | undefined;
      m.fn("total", { params: [["items", k.t.array(k.t.i32)]], ret: k.t.i32 }, (f, items) => {
        const sum = f.var("sum", k.i32(0));
        const add = f.lambda("add", { params: [["item", k.t.i32]] }, (g, item) => g.do(k.set(k.local(sum), k.local(item), "add")));
        each = m.forEach(items, add);
        f.do(each);
        f.return(k.local(sum));
      });
      return each;
    });
    expect(a.lambda("add")).toBe("inline [sum: variable assigned]");
    expect(each && a.facts.callback(each.id, 1)).toEqual({ kind: "inline", def: a.def("add") });
    expect(a.diagnostics).toEqual([]);
  });

  test("a function used as a callee and as a non-escaping argument is static", () => {
    const [a, calls] = analyseModule((m) => {
      const { k } = m;
      const { def, call } = apply(m);
      const calls: HirExpr[] = [call()];
      m.fn("main", { ret: k.t.i32 }, (f) => {
        const base = f.const("base", k.i32(10));
        const add = f.fn("add", { params: [["n", k.t.i32]], ret: k.t.i32 }, (g, n) => g.return(k.bin("add", k.local(n), k.local(base))));
        calls.push(k.call(k.lambda(add), k.i32(1)), k.call(k.fnRef(def), k.i32(2), k.lambda(add)));
        f.return(k.bin("add", calls[1]!, calls[2]!));
      });
      return calls;
    });
    expect(a.lambda("add")).toBe("static [base: variable]");
    expect(param(a, "step")).toEqual({ bindings: ["add"], dynamic: false });
    expect(calls.map(a.callee)).toEqual(["param step", "direct add", "direct apply"]);
    expect(a.facts.argBinding(calls[2]!.id, 1)).toEqual({ kind: "lambda", def: a.def("add") });
    expect(a.facts.argBinding(calls[2]!.id, 0)).toBeNull();
    expect(a.names(a.facts.targets(a.facts.callee(calls[0]!.id)))).toEqual(["add"]);
    expect(a.members(a.facts.classAt({ kind: "local", local: a.local("step") }))).toEqual([]);
  });

  test("a local bound to a function and never reassigned has no value", () => {
    const [a, calls] = analyseModule((m) => {
      const { k } = m;
      const { def } = apply(m);
      const calls: HirExpr[] = [];
      m.fn("main", { ret: k.t.i32 }, (f) => {
        const base = f.const("base", k.i32(10));
        const other = f.const("other", f.arrow("plus", [["n", k.t.i32]], k.t.i32, (_, n) => k.bin("add", k.local(n), k.local(base))));
        const again = f.const("again", k.local(other));
        const named = f.const("named", k.fnRef(def));
        // The lambda names `again`; what it captures is the variable behind it.
        const outer = f.arrow("outer", [["n", k.t.i32]], k.t.i32, (_, n) => k.call(k.local(again), k.local(n)));
        calls.push(k.call(k.local(again), k.i32(1)), k.call(k.local(named), k.i32(2), outer));
        f.return(k.bin("add", calls[0]!, calls[1]!));
      });
      return calls;
    });
    expect(a.lambda("plus")).toBe("static [base: variable]");
    expect(a.lambda("outer")).toBe("static [base: variable]");
    expect(a.facts.staticLocal(a.local("again"))).toEqual({ kind: "lambda", def: a.def("plus") });
    expect(a.facts.staticLocal(a.local("named"))).toEqual({ kind: "function", def: a.def("apply") });
    expect(a.facts.staticLocal(a.local("base"))).toBeNull();
    expect(calls.map(a.callee)).toEqual(["direct plus", "direct apply"]);
  });

  test("one use as a value makes every use of the function dynamic, and the local that names it", () => {
    const [a, calls] = analyseModule((m) => {
      const { k } = m;
      const { def } = apply(m);
      const calls: HirExpr[] = [];
      m.fn("main", { ret: k.t.i32 }, (f) => {
        const clip = f.fn("clip", { params: [["n", k.t.i32]], ret: k.t.i32 }, (g, n) => g.return(k.local(n)));
        const named = f.const("named", k.lambda(clip));
        const steps = f.const("steps", k.array(m.step));
        f.do(m.push(steps, k.lambda(clip)));
        calls.push(k.call(k.lambda(clip), k.i32(1)), k.call(k.local(named), k.i32(1)), k.call(k.fnRef(def), k.i32(2), k.lambda(clip)));
        f.return(calls.reduce((x, y) => k.bin("add", x, y)));
      });
      return calls;
    });
    expect(a.lambda("clip")).toBe("escaping []");
    expect(a.facts.staticLocal(a.local("named"))).toBeNull();
    expect(calls.map(a.callee)).toEqual(["direct clip", "class {clip}", "direct apply"]);
    expect(param(a, "step")).toBeNull();
    expect(a.members(a.facts.classAt({ kind: "local", local: a.local("step") }))).toEqual(["clip"]);
  });

  const escapes: readonly (readonly [use: string, build: (m: ClosureModule, f: FnKit, lambda: HirExpr) => HirExpr])[] = [
    ["converted to an option", (m, _, lambda) => m.k.some(lambda)],
    ["stored in a field", (m, _, lambda) => m.k.object(object(m.k.t, [field("run", m.step)]), { run: lambda })],
    ["an element", (m, _, lambda) => m.k.array(m.step, lambda)],
    ["selected by a conditional", (m, f, lambda) => m.k.cond(m.k.b.bool(true, SPAN), lambda, m.increment(f, "other"))],
    ["an argument of an intrinsic that is no callback", (m, _, lambda) => m.intrinsic("val.copy", m.step, lambda)],
    ["an argument of a call through a value", (m, f, lambda) => {
      const taker = f.var("taker", f.arrow("take", [["h", m.step]], m.k.t.i32, (_, h) => m.k.call(m.k.local(h), m.k.i32(1))));
      return m.k.call(m.k.local(taker), lambda);
    }],
  ];
  for (const [use, build] of escapes) {
    test(`escapes: ${use}`, () => {
      const [a] = analyseModule((m) => void m.fn("main", {}, (f) => f.do(build(m, f, m.increment(f, "subject")))));
      expect(a.lambda("subject")).toBe("escaping []");
    });
  }

  test("escapes: an async lambda, an argument of an extern function, a returned lambda", () => {
    const k = new Kit("solid");
    const { t, b } = k;
    const step = t.fn([t.i32], t.i32);
    const host = b.declareModule({ file: idOf<FileId>(1), name: "host", kind: "extern" });
    const register = b.externFn({ name: "register", module: host, span: SPAN, params: [{ name: "run", ty: step }], ret: step, async: false });
    b.finishModule(host, { items: [register], init: null, exports: new Map(), imports: [] });
    const m = k.module("m");
    const arrow = (f: FnKit, name: string) => f.arrow(name, [["n", t.i32]], t.i32, (_, n) => k.local(n));
    m.fn("main", { ret: step }, (f) => {
      f.do(k.call(f.lambda("later", { async: true }, () => {})));
      f.const("given", k.call(k.fnRef(register), arrow(f, "passed")));
      f.return(arrow(f, "returned"));
    });
    m.finish(undefined, [host]);
    const a = analyse(k.sample("extern", { kind: "headless", module: m.id }));
    expect(["later", "passed", "returned"].map(a.lambda)).toEqual(["escaping []", "escaping []", "escaping []"]);
    // What the host returns is not a function of the program.
    const given = a.facts.classAt({ kind: "local", local: a.local("given") });
    expect(given !== null && a.facts.classes.get(given)).toMatchObject({ members: [], open: true });
    expect(a.members(a.facts.classAt({ kind: "externParam", fn: register, index: 0 }))).toEqual(["passed"]);
  });

  test("a thunk of a dialect operation escapes", () => {
    const k = new Kit("solid");
    const m = k.module("m");
    const app = m.fn("App", { ret: k.t.view, exported: true }, (f) => {
      const [count, setCount] = f.signal("count", "setCount", k.i32(0));
      f.do(k.setSignal(k.local(setCount), k.i32(1)));
      f.return(k.textElement(f.insert(() => k.call(k.local(count)))));
    });
    m.finish();
    const a = analyse(k.sample("view", { kind: "app", module: m.id, component: app }));
    expect(a.lambda("insert")).toBe("escaping [count: copy]");
    const getter = a.facts.classAt({ kind: "local", local: a.local("count") });
    expect(getter !== null && a.facts.classes.get(getter).open).toBe(true);
  });
});

describe("non-escaping parameters", () => {
  test("a parameter passed to a non-escaping parameter is one", () => {
    const [a] = analyseModule((m) => {
      const { k } = m;
      const inner = apply(m, "inner", "innerStep").def;
      const outer = m.fn("outer", { params: [["f", m.step]], ret: k.t.i32 }, (f, p) => f.return(k.call(k.fnRef(inner), k.i32(1), k.local(p))));
      m.fn("main", { ret: k.t.i32 }, (f) => f.return(k.bin("add", k.call(k.fnRef(outer), m.increment(f, "first")), k.call(k.fnRef(inner), k.i32(3), m.increment(f, "second")))));
    });
    expect(param(a, "f")).toEqual({ bindings: ["first"], dynamic: false });
    expect(param(a, "innerStep")).toEqual({ bindings: ["first", "second"], dynamic: false });
    expect([a.lambda("first"), a.lambda("second")]).toEqual(["static []", "static []"]);
  });

  test("a parameter that is stored escapes, and so does everything passed to it", () => {
    const [a] = analyseModule((m) => {
      const { k } = m;
      const queue = m.module.global("queue", k.t.array(m.step));
      const store = m.fn("store", { params: [["kept", m.step]] }, (f, kept) => f.do(m.intrinsic("arr.push", k.t.i32, k.global(queue), k.local(kept))));
      const pass = m.fn("pass", { params: [["f", m.step]], ret: k.t.i32 }, (f, p) => {
        f.do(k.call(k.fnRef(store), k.local(p)));
        f.return(k.call(k.local(p), k.i32(1)));
      });
      m.fn("main", { ret: k.t.i32 }, (f) => f.return(k.call(k.fnRef(pass), m.increment(f, "given"))));
      m.init = (f) => f.add(k.b.globalInit(queue, k.array(m.step), SPAN));
    });
    expect([param(a, "kept"), param(a, "f")]).toEqual([null, null]);
    expect(a.lambda("given")).toBe("escaping []");
    expect(a.members(a.facts.classAt({ kind: "global", def: a.def("queue") }, [{ kind: "inner" }]))).toEqual(["given"]);
  });

  test("a recursive function may pass its parameter to itself", () => {
    const [a] = analyseModule((m) => {
      const { k } = m;
      const walk = m.module.declare("walk", { params: [["n", k.t.i32], ["visit", m.step]], ret: k.t.i32 });
      k.define(walk, m.module.id, [["n", k.t.i32], ["visit", m.step]], null, (f, n, visit) => {
        f.add(m.if(f, m.less(n, 1), () => f.return(k.i32(0))));
        f.do(k.call(k.local(visit), k.local(n)));
        f.return(k.call(k.fnRef(walk), k.bin("sub", k.local(n), k.i32(1)), k.local(visit)));
      });
      m.fn("main", { ret: k.t.i32 }, (f) => f.return(k.call(k.fnRef(walk), k.i32(5), m.increment(f, "visitor"))));
    });
    expect(param(a, "visit")).toEqual({ bindings: ["visitor"], dynamic: false });
    expect(a.lambda("visitor")).toBe("static []");
  });

  test("a lambda around the parameter it is passed to has no finite set of instances, and escapes", () => {
    const [a] = analyseModule((m) => {
      const { k } = m;
      const params = [["n", k.t.i32], ["f", m.step]] as const;
      const wrap = m.module.declare("wrap", { params, ret: k.t.i32 });
      k.define(wrap, m.module.id, params, null, (g, n, f) => {
        g.add(m.if(g, m.less(n, 1), () => g.return(k.call(k.local(f), k.local(n)))));
        const around = g.arrow("around", [["x", k.t.i32]], k.t.i32, (_, x) => k.call(k.local(f), k.local(x)));
        g.return(k.call(k.fnRef(wrap), k.bin("sub", k.local(n), k.i32(1)), around));
      });
      m.fn("main", { ret: k.t.i32 }, (f) => f.return(k.call(k.fnRef(wrap), k.i32(5), m.increment(f, "base"))));
    });
    expect(param(a, "f")).toBeNull();
    expect([a.lambda("around"), a.lambda("base")]).toEqual(["escaping [f: copy]", "escaping []"]);
    expect(a.members(a.facts.classAt({ kind: "local", local: a.local("f") }))).toEqual(["around", "base"]);
  });

  test("a static lambda may capture a non-escaping parameter, an escaping one makes it escape", () => {
    const build = (stored: boolean) =>
      analyseModule((m) => {
        const { k } = m;
        const { def } = apply(m);
        const twice = m.fn("twice", { params: [["f", m.step]], ret: k.t.i32 }, (g, f) => {
          const both = g.arrow("both", [["x", k.t.i32]], k.t.i32, (_, x) => k.call(k.local(f), k.call(k.local(f), k.local(x))));
          if (stored) g.const("steps", k.array(m.step, both));
          else g.do(k.call(k.fnRef(def), k.i32(1), both));
          g.return(k.i32(0));
        });
        m.fn("main", { ret: k.t.i32 }, (f) => f.return(k.call(k.fnRef(twice), m.increment(f, "base"))));
      })[0];
    const kept = build(false);
    expect([kept.lambda("both"), kept.lambda("base")]).toEqual(["static [f: variable]", "static []"]);
    const stored = build(true);
    expect([stored.lambda("both"), stored.lambda("base")]).toEqual(["escaping [f: copy]", "escaping []"]);
    expect(param(stored, "f")).toBeNull();
  });

  test("a parameter gets a function in one call and a value in another", () => {
    const [a, call] = analyseModule((m) => {
      const { k } = m;
      const { def, call } = apply(m);
      m.fn("main", { ret: k.t.i32 }, (f) => {
        const pick = f.const("pick", k.cond(k.b.bool(true, SPAN), m.increment(f, "x"), m.increment(f, "y")));
        f.return(k.bin("add", k.call(k.fnRef(def), k.i32(1), k.local(pick)), k.call(k.fnRef(def), k.i32(1), m.increment(f, "z"))));
      });
      return call();
    });
    expect(param(a, "step")).toEqual({ bindings: ["z"], dynamic: true });
    expect(["x", "y", "z"].map(a.lambda)).toEqual(["escaping []", "escaping []", "static []"]);
    expect(a.callee(call)).toBe("param step");
    expect(a.names(a.facts.targets(a.facts.callee(call.id)))).toEqual(["x", "y", "z"]);
  });

  test("the host cannot call an exported function that takes a function, so its calls are those of the program", () => {
    const [a] = analyseModule((m) => {
      const { k } = m;
      const exported = m.fn("exported", { exported: true, params: [["e", m.step]], ret: k.t.i32 }, (f, e) => f.return(k.call(k.local(e), k.i32(1))));
      m.fn("main", { ret: k.t.i32 }, (f) => f.return(k.call(k.fnRef(exported), m.increment(f, "given"))));
    });
    expect(param(a, "e")).toEqual({ bindings: ["given"], dynamic: false });
    expect(a.lambda("given")).toBe("static []");
  });

  test("parameters of functions that are only values hold values", () => {
    const [a, call] = analyseModule((m) => {
      const { k } = m;
      const { def, call } = apply(m);
      m.fn("main", {}, (f) => void f.var("held", k.fnRef(def)));
      return call();
    });
    expect(param(a, "step")).toBeNull();
    expect(a.callee(call)).toBe("class {}");
  });

  test("an optional parameter is not one", () => {
    const [a] = analyseModule((m) => {
      const { k } = m;
      const done = k.t.option(m.step);
      const finish = m.fn("finish", { params: [["done", done]] }, (f, p) => {
        const binder = f.local("present", m.step, "binder");
        f.do(k.b.optChain(k.local(p), binder, k.call(k.local(binder), k.i32(1)), SPAN));
      });
      m.fn("main", {}, (f) => f.do(k.call(k.fnRef(finish), k.some(m.increment(f, "given")))));
    });
    expect(param(a, "done")).toBeNull();
    expect(a.lambda("given")).toBe("escaping []");
    expect(a.members(a.facts.classAt({ kind: "local", local: a.local("done") }, [{ kind: "inner" }]))).toEqual(["given"]);
    expect(a.members(a.facts.classAt({ kind: "local", local: a.local("present") }))).toEqual(["given"]);
  });
});
