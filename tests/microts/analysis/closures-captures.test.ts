// What becomes of the variables an escaping lambda captures: copies, own state, cells of a
// setup scope, and MT7010; and the order "after the closure exists".

import { describe, expect, test } from "bun:test";
import type { HirExpr } from "../../../microts/compiler/hir/nodes.ts";
import type { DefId, LocalId } from "../../../microts/compiler/support/ids.ts";
import { type FnKit, Kit, SPAN } from "../hir/kit.ts";
import { type Analysis, analyse, analyseModule, at, type ClosureModule } from "./closures-kit.ts";

/** The diagnostics as `line: labels`. */
function reports({ diagnostics }: Analysis): readonly string[] {
  return diagnostics.map(({ code, primary, labels }) => `${code}@${primary.start} [${labels.map(({ span }) => span.start).join(", ")}]`);
}

/** One function around a list of stored closures. The body gets the list. */
function storing(build: (m: ClosureModule, f: FnKit, readers: LocalId) => void): Analysis {
  return analyseModule((m) => void m.fn("main", { params: [["flag", m.k.t.bool]] }, (f) => build(m, f, m.readers(f))))[0];
}

/** `() => variable`, stored. */
function store(m: ClosureModule, f: FnKit, readers: LocalId, variable: LocalId, name = "read"): void {
  f.do(m.push(readers, m.lambdaAt(f, 50, name, { ret: m.k.t.i32 }, (g) => g.return(m.k.local(variable)))));
}

/** The definition a lambda node names. */
function defOf(lambda: HirExpr): DefId {
  if (lambda.kind !== "lambda") throw new Error("not a lambda");
  return lambda.def;
}

/** `() => { variable += 1; return variable; }` */
function bump(m: ClosureModule, f: FnKit, line: number, name: string, variable: LocalId): HirExpr {
  return m.lambdaAt(f, line, name, { ret: m.k.t.i32 }, (g) => {
    g.do(m.assign(line + 1, variable, m.k.i32(1), "add"));
    g.return(m.k.local(variable));
  });
}

describe("copies", () => {
  test("a variable that is assigned before the capture only", () => {
    const a = storing((m, f, readers) => {
      const v = f.var("v", m.k.i32(1));
      f.do(m.assign(10, v, m.k.i32(2)));
      f.add(m.while(f, m.less(v, 9), () => f.do(m.assign(11, v, m.k.i32(1), "add"))));
      store(m, f, readers, v);
    });
    expect(a.lambda("read")).toBe("escaping [v: copy]");
    expect(reports(a)).toEqual([]);
  });

  test("a variable of a loop body is a new one in every round", () => {
    const a = storing((m, f, readers) => {
      f.add(
        m.forOf(f, "item", m.k.array(m.k.t.i32, m.k.i32(1)), m.k.t.i32, (item) => {
          const v = f.var("v", m.k.local(item));
          f.do(m.assign(10, v, m.k.i32(20)));
          store(m, f, readers, v);
          store(m, f, readers, item, "readItem");
        }),
      );
    });
    expect([a.lambda("read"), a.lambda("readItem")]).toEqual(["escaping [v: copy]", "escaping [item: copy]"]);
    expect(reports(a)).toEqual([]);
  });

  test("the variable of a for header is copied for every round, so its step is not an assignment after the capture", () => {
    const a = storing((m, f, readers) => f.add(m.for(f, "i", (i) => store(m, f, readers, i))));
    expect(a.lambda("read")).toBe("escaping [i: copy]");
    expect(reports(a)).toEqual([]);
  });

  test("an assignment on another path, or before a return, is not after the capture", () => {
    const a = storing((m, f, readers) => {
      const v = f.var("v", m.k.i32(1));
      const flag = () => m.k.b.bool(true, SPAN);
      f.add(m.if(f, flag(), () => store(m, f, readers, v), () => f.do(m.assign(10, v, m.k.i32(2)))));
      const w = f.var("w", m.k.i32(1));
      f.add(
        m.while(f, m.less(w, 3), () => {
          f.add(m.if(f, flag(), () => {
            store(m, f, readers, w, "last");
            f.return();
          }));
          f.do(m.assign(11, w, m.k.i32(1), "add"));
        }),
      );
    });
    expect([a.lambda("read"), a.lambda("last")]).toEqual(["escaping [v: copy]", "escaping [w: copy]"]);
    expect(reports(a)).toEqual([]);
  });

  test("a helper that assigns and is called before the capture only", () => {
    const a = storing((m, f, readers) => {
      const v = f.var("v", m.k.i32(1));
      const set = f.fn("set", {}, (g) => g.do(m.assign(10, v, m.k.i32(2))));
      const show = f.fn("show", { ret: m.k.t.i32 }, (g) => g.return(m.k.local(v)));
      f.do(m.k.call(m.k.lambda(show)));
      f.do(m.k.call(m.k.lambda(set)));
      store(m, f, readers, v);
      // The order of calls counts, not that both helpers were called before.
      f.do(m.k.call(m.k.lambda(show)));
    });
    expect([a.lambda("read"), a.lambda("set")]).toEqual(["escaping [v: copy]", "static [v: variable assigned]"]);
    expect(reports(a)).toEqual([]);
  });
});

describe("MT7010", () => {
  test("an assignment after the capture, reported at the first one in the source", () => {
    const a = storing((m, f, readers) => {
      const v = f.var("v", m.k.i32(1));
      f.do(m.assign(10, v, m.k.i32(2)));
      store(m, f, readers, v);
      f.do(m.assign(60, v, m.k.i32(3)));
      f.do(m.assign(61, v, m.k.i32(4)));
    });
    expect(a.lambda("read")).toBe("escaping [v: rejected]");
    expect(reports(a)).toEqual(["MT7010@60 [50]"]);
  });

  test("a variable outside the loop is one variable for all rounds", () => {
    const a = storing((m, f, readers) => {
      const v = f.var("v", m.k.i32(0));
      f.add(
        m.while(f, m.less(v, 3), () => {
          // Before the capture in the text, after it in the next round.
          f.do(m.assign(40, v, m.k.i32(1), "add"));
          store(m, f, readers, v);
        }),
      );
    });
    expect(reports(a)).toEqual(["MT7010@40 [50]"]);
  });

  test("an assignment in the body of a for statement, and one behind `continue`", () => {
    const a = storing((m, f, readers) => {
      const { b } = m.k;
      f.add(
        m.for(f, "i", (i) => {
          store(m, f, readers, i);
          f.do(m.assign(60, i, m.k.i32(5)));
        }),
      );
      const v = f.var("v", m.k.i32(0));
      const loop = m.while(f, m.less(v, 3), () => {
        f.do(m.assign(70, v, m.k.i32(1), "add"));
        f.add(
          m.forOf(f, "item", m.k.array(m.k.t.i32, m.k.i32(1)), m.k.t.i32, () => {
            store(m, f, readers, v, "inner");
            f.add(b.stmt("continue", { label: "outer" }, SPAN));
          }),
        );
        f.return();
      });
      f.add(b.stmt("labeled", { label: "outer", body: loop }, SPAN));
    });
    expect(reports(a)).toEqual(["MT7010@60 [50]", "MT7010@70 [50]"]);
  });

  test("an assignment in a helper that is called after the capture, and in a callback", () => {
    const a = storing((m, f, readers) => {
      const { k } = m;
      const v = f.var("v", k.i32(1));
      const set = f.fn("set", {}, (g) => g.do(m.assign(10, v, k.i32(2))));
      store(m, f, readers, v);
      f.do(k.call(k.lambda(set)));
      const items = f.const("items", k.array(k.t.i32, k.i32(1)));
      const w = f.var("w", k.i32(1));
      // One callback both stores a closure and assigns: the next element comes after it.
      f.do(
        m.forEach(items, f.lambda("each", { params: [["item", k.t.i32]] }, (g, item) => {
          g.do(m.assign(20, w, k.local(item)));
          store(m, g, readers, w, "readW");
        })),
      );
    });
    expect(a.lambda("each")).toBe("inline [readers: variable, w: variable assigned]");
    expect(reports(a)).toEqual(["MT7010@10 [50]", "MT7010@20 [50]"]);
  });

  test("a call of a helper that assigns is the write, a callback written in the call is not", () => {
    const a = storing((m, f, readers) => {
      const { k } = m;
      const callAt = (line: number, callee: HirExpr): HirExpr => k.b.call(callee, [], at(line));
      const v = f.var("v", k.i32(1));
      const set = defOf(m.lambdaAt(f, 10, "set", {}, (g) => g.do(m.assign(11, v, k.i32(2)))));
      f.do(callAt(20, k.lambda(set)));
      store(m, f, readers, v);
      const items = f.const("items", k.array(k.t.i32, k.i32(1)));
      // The callback has the span of the call in this kit; the helper it calls is elsewhere.
      f.do(m.forEach(items, f.lambda("each", { params: [["item", k.t.i32]] }, (g) => g.do(callAt(60, k.lambda(set))))));
      f.do(callAt(70, k.lambda(set)));
    });
    expect(reports(a)).toEqual(["MT7010@60 [50]"]);
  });

  test("two functions given to one call run in an unknown order", () => {
    const [a] = analyseModule((m) => {
      const { k } = m;
      const action = k.t.fn([], k.t.unit);
      const both = m.fn("both", { params: [["f", action], ["g", action]] }, (f, p, q) => {
        f.do(k.call(k.local(p)));
        f.do(k.call(k.local(q)));
      });
      m.fn("main", {}, (f) => {
        const readers = m.readers(f);
        const v = f.var("v", k.i32(0));
        const set = f.lambda("set", {}, (g) => g.do(m.assign(10, v, k.i32(1))));
        const keep = f.lambda("keep", {}, (g) => store(m, g, readers, v));
        f.do(k.call(k.fnRef(both), set, keep));
      });
    });
    expect([a.lambda("set"), a.lambda("keep")]).toEqual(["static [v: variable assigned]", "static [readers: variable, v: variable]"]);
    expect(reports(a)).toEqual(["MT7010@10 [50]"]);
  });

  test("two closures that share an assigned variable: one report with both", () => {
    const a = storing((m, f, readers) => {
      const v = f.var("v", m.k.i32(0));
      f.do(m.push(readers, bump(m, f, 20, "increase", v)));
      f.do(m.push(readers, m.lambdaAt(f, 30, "show", { ret: m.k.t.i32 }, (g) => g.return(m.k.local(v)))));
    });
    expect([a.lambda("increase"), a.lambda("show")]).toEqual(["escaping [v: rejected assigned]", "escaping [v: rejected]"]);
    expect(reports(a)).toEqual(["MT7010@21 [20, 30]"]);
  });

  test("a closure created in a loop over a variable of the function, or named twice, is more than one closure", () => {
    const a = storing((m, f, readers) => {
      const v = f.var("v", m.k.i32(0));
      f.add(m.while(f, m.less(v, 3), () => f.do(m.push(readers, bump(m, f, 20, "looped", v)))));
      const w = f.var("w", m.k.i32(0));
      const twice = bump(m, f, 30, "twice", w);
      f.do(m.push(readers, twice));
      f.do(m.push(readers, m.k.lambda(defOf(twice))));
    });
    expect(reports(a)).toEqual(["MT7010@21 [20]", "MT7010@31 [30]"]);
  });

  test("a hoisted function that is stored above the declaration of its variable", () => {
    const a = storing((m, f, readers) => {
      const v = f.local("v", m.k.t.i32, "let");
      store(m, f, readers, v);
      f.add(m.k.b.let(v, m.k.i32(1), at(60)));
    });
    expect(reports(a)).toEqual(["MT7010@60 [50]"]);
    expect(a.diagnostics[0]?.message).toBe("`v` is initialised after a stored function has captured it");
  });

  test("a lambda between the variable and the closure: the outer one is named", () => {
    const a = storing((m, f) => {
      const v = f.var("v", m.k.i32(0));
      const maker = m.lambdaAt(f, 20, "maker", { ret: m.reader }, (g) => g.return(bump(m, g, 30, "made", v)));
      f.const("makers", m.k.array(maker.ty, maker));
    });
    expect([a.lambda("maker"), a.lambda("made")]).toEqual(["escaping [v: rejected]", "escaping [v: rejected assigned]"]);
    expect(reports(a)).toEqual(["MT7010@31 [20]"]);
  });
});

describe("own state", () => {
  test("a counter returned from a function", () => {
    const [a, call] = analyseModule((m) => {
      const { k } = m;
      const counter = m.fn("counter", { params: [["start", k.t.i32]], ret: m.reader }, (f, start) => {
        const count = f.var("count", k.local(start));
        f.return(bump(m, f, 20, "next", count));
      });
      let call: HirExpr | undefined;
      m.fn("main", { ret: k.t.i32 }, (f) => {
        const next = f.const("counterValue", k.call(k.fnRef(counter), k.i32(0)));
        call = k.call(k.local(next));
        f.return(call);
      });
      return call;
    });
    expect(a.lambda("next")).toBe("escaping [count: own assigned]");
    const id = a.facts.classAt({ kind: "local", local: a.local("counterValue") });
    expect(id !== null && a.facts.classes.get(id).ownState).toBe(true);
    expect(call && a.callee(call)).toBe("class {next}");
    expect(reports(a)).toEqual([]);
  });

  test("the variable may be used before the closure exists, and by helpers the closure calls", () => {
    const a = storing((m, f, readers) => {
      const { k } = m;
      const v = f.var("v", k.i32(0));
      const step = f.fn("step", {}, (g) => g.do(m.assign(10, v, k.i32(1), "add")));
      f.do(k.call(k.lambda(step)));
      f.do(k.log("v ", k.local(v)));
      const own = m.lambdaAt(f, 20, "own", { ret: k.t.i32 }, (g) => {
        g.do(k.call(k.lambda(step)));
        g.return(k.local(v));
      });
      f.do(m.push(readers, own));
    });
    expect([a.lambda("own"), a.lambda("step")]).toEqual(["escaping [v: own assigned]", "static [v: variable assigned]"]);
  });

  test("a use after the closure exists ends it, also one in a helper", () => {
    const a = storing((m, f, readers) => {
      const { k } = m;
      const v = f.var("v", k.i32(0));
      const show = f.fn("show", { ret: k.t.i32 }, (g) => g.return(k.local(v)));
      f.do(m.push(readers, bump(m, f, 20, "own", v)));
      f.do(k.call(k.lambda(show)));
    });
    expect(reports(a)).toEqual(["MT7010@21 [20]"]);
  });

  test("a closure created in a loop body owns the variable of its round", () => {
    const a = storing((m, f, readers) => {
      f.add(
        m.forOf(f, "item", m.k.array(m.k.t.i32, m.k.i32(1)), m.k.t.i32, (item) => {
          const v = f.var("v", m.k.local(item));
          f.do(m.push(readers, bump(m, f, 20, "own", v)));
        }),
      );
    });
    expect(a.lambda("own")).toBe("escaping [v: own assigned]");
  });

  test("a closure that names itself denotes the running one", () => {
    const [a, { self, created }] = analyseModule((m) => {
      const { k } = m;
      let self: HirExpr | undefined;
      let created: HirExpr | undefined;
      m.fn("main", { ret: m.reader }, (f) => {
        const v = f.var("v", k.i32(0));
        const again = f.fn("again", { ret: k.t.i32 }, (g) => {
          g.do(m.assign(10, v, k.i32(1), "add"));
          const named = k.lambda(g.id);
          self = named;
          g.add(m.if(g, m.less(v, 3), () => g.return(k.call(named))));
          g.return(k.local(v));
        });
        created = k.lambda(again);
        f.return(created);
      });
      return { self, created };
    });
    expect(a.lambda("again")).toBe("escaping [v: own assigned]");
    expect(self && a.facts.isRunningClosure(self.id)).toBe(true);
    expect(created && a.facts.isRunningClosure(created.id)).toBe(false);
  });
});

describe("setup scopes", () => {
  const counter = (m: ClosureModule, f: FnKit) => {
    const { k } = m;
    const v = f.var("v", k.i32(0));
    const shown = f.var("plain", k.i32(0));
    const readers = m.readers(f);
    store(m, f, readers, v);
    f.do(m.push(readers, bump(m, f, 20, "increase", v)));
    store(m, f, readers, shown, "readPlain");
  };

  test("a shared variable of a module initialiser is a cell", () => {
    const [a] = analyseModule((m) => {
      m.init = (f) => counter(m, f);
    });
    expect([a.lambda("read"), a.lambda("increase"), a.lambda("readPlain")]).toEqual(["escaping [v: cell]", "escaping [v: cell assigned]", "escaping [plain: copy]"]);
    expect(a.facts.promoted).toEqual([a.local("v")]);
    expect([a.facts.isPromoted(a.local("v")), a.facts.isPromoted(a.local("plain"))]).toEqual([true, false]);
    expect(reports(a)).toEqual([]);
  });

  test("a variable of a loop in a module initialiser is not one variable, so no cell holds it", () => {
    const [a] = analyseModule((m) => {
      m.init = (f) => f.add(m.forOf(f, "item", m.k.array(m.k.t.i32, m.k.i32(1)), m.k.t.i32, () => counter(m, f)));
    });
    expect(a.facts.promoted).toEqual([]);
    expect(reports(a)).toEqual(["MT7010@21 [50, 20]"]);
  });

  test("a component is a setup scope", () => {
    const k = new Kit("solid");
    const m = k.module("m");
    const app = m.fn("App", { ret: k.t.view, exported: true }, (f) => {
      const v = f.var("v", k.i32(0));
      f.do(k.b.expr("solid.onMount", { fn: f.lambda("mounted", {}, (g) => g.do(k.set(k.local(v), k.i32(1)))) }, k.t.unit, SPAN));
      f.return(k.textElement(f.insert(() => k.local(v))));
    });
    m.finish();
    const a = analyse(k.sample("component", { kind: "app", module: m.id, component: app }));
    expect([a.lambda("mounted"), a.lambda("insert")]).toEqual(["escaping [v: cell assigned]", "escaping [v: cell]"]);
  });
});
