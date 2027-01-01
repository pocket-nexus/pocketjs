import { describe, expect, test } from "bun:test";
import { MAX_NESTING } from "../../../microts/compiler/analysis/instantiate.ts";
import { assertMonomorphic, genericRemains } from "../../../microts/compiler/analysis/instantiate-verify.ts";
import { walkProgram } from "../../../microts/compiler/hir/visit.ts";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import type { DefId, TyId } from "../../../microts/compiler/support/ids.ts";
import { Kit, type ModuleKit, type Sample, SPAN } from "../hir/kit.ts";
import { coreForms, languageForms } from "../hir/samples.ts";
import { field, object } from "../types/helpers.ts";
import { at, generic, program, run, runRejected, runValid } from "./instantiate-kit.ts";

function identity(k: Kit, m: ModuleKit, exported = false): DefId {
  const id = generic(k, m.id, null, "identity", { of: ["T"], exported, sig: (T) => ({ params: [["value", T]], ret: T }) }, () => (f, value) => f.return(k.local(value)));
  return m.item("identity", exported, id);
}

describe("functions", () => {
  test("one instance per list of type arguments", () => {
    const result = runValid(
      program((k, m) => {
        const id = identity(k, m);
        m.fn("main", { exported: true }, (f) => {
          f.do(k.call(k.fnRef(id, k.t.i32), k.i32(1)));
          f.do(k.call(k.fnRef(id, k.t.str), k.str("a")));
          f.do(k.call(k.fnRef(id, k.t.i32), k.i32(2)));
        });
      }),
    );
    expect(result.names).toEqual(["main", "identity<i32>", "identity<string>"]);
    expect(result.print("main")).toBe(["export function main@1(): void {", "  identity@2(1)", '  identity@3("a")', "  identity@2(2)", "}"].join("\n"));
    expect(result.print("identity<string>")).toBe(["function identity@3(value#1: string): string {", "  return value#1", "}"].join("\n"));
  });

  test("a call with a derived type argument", () => {
    const result = runValid(
      program((k, m) => {
        const id = identity(k, m);
        const wrap = generic(k, m.id, null, "wrap", { of: ["T"], sig: (T) => ({ params: [["value", T]], ret: k.t.array(T) }) }, (T) => (f, value) => {
          f.return(k.call(k.fnRef(id, k.t.array(T)), k.array(T, k.local(value))));
        });
        m.item("wrap", false, wrap);
        m.fn("main", { exported: true }, (f) => f.do(k.call(k.fnRef(wrap, k.t.i32), k.i32(1))));
      }),
    );
    expect(result.names).toEqual(["main", "wrap<i32>", "identity<i32[]>"]);
  });

  test("arguments that differ below an array", () => {
    const result = runValid(
      program((k, m) => {
        const count = generic(k, m.id, null, "count", { of: ["T"], sig: (T) => ({ params: [["items", k.t.array(T)]], ret: k.t.i32 }) }, () => (f, items) => f.return(k.length(k.local(items))));
        m.item("count", false, count);
        m.fn("main", { exported: true }, (f) => {
          f.do(k.call(k.fnRef(count, k.t.array(k.t.i32)), k.array(k.t.array(k.t.i32))));
          f.do(k.call(k.fnRef(count, k.t.array(k.t.str)), k.array(k.t.array(k.t.str))));
        });
      }),
    );
    expect(result.names).toEqual(["main", "count<i32[]>", "count<string[]>"]);
    expect(result.print("count<string[]>")).toContain("items#1: string[][]");
  });

  test("structurally equal arguments are one argument", () => {
    const result = runValid(
      program((k, m) => {
        const id = identity(k, m);
        const pair = generic(k, m.id, null, "pair", { of: ["A", "B"], sig: (A, B) => ({ params: [["a", A], ["b", B]], ret: k.t.tuple([A, B]) }) }, (A, B) => (f, a, b) => {
          const ty = k.t.tuple([A, B]);
          f.return(k.call(k.fnRef(id, ty), k.b.expr("tuple", { elems: [k.local(a), k.local(b)] }, ty, SPAN)));
        });
        m.item("pair", false, pair);
        m.fn("main", { exported: true }, (f) => {
          f.do(k.call(k.fnRef(pair, k.t.i32, k.t.i32), k.i32(1), k.i32(2)));
          f.do(k.call(k.fnRef(id, k.t.fixed(k.t.i32, 2)), k.call(k.fnRef(pair, k.t.i32, k.t.i32), k.i32(3), k.i32(4))));
        });
      }),
    );
    expect(result.names).toEqual(["main", "pair<i32, i32>", "identity<[i32, i32]>"]);
  });

  test("recursion at one type ends in one instance", () => {
    const result = runValid(
      program((k, m) => {
        const last = generic(k, m.id, null, "last", { of: ["T"], sig: (T) => ({ params: [["value", T], ["n", k.t.i32]], ret: T }) }, (T) => (f, value, n) => {
          const next = k.call(k.fnRef(f.id, T), k.local(value), k.bin("sub", k.local(n), k.i32(1)));
          f.return(k.cond(k.bin("eq", k.local(n), k.i32(0)), k.local(value), next));
        });
        m.item("last", false, last);
        m.fn("main", { exported: true }, (f) => f.do(k.call(k.fnRef(last, k.t.str), k.str("a"), k.i32(3))));
      }),
    );
    expect(result.names).toEqual(["main", "last<string>"]);
  });

  test("parameters that change places end", () => {
    const result = runValid(
      program((k, m) => {
        const swap = generic(k, m.id, null, "swap", { of: ["A", "B"], sig: (A, B) => ({ params: [["a", A], ["b", B]], ret: k.t.unit }) }, (A, B) => (f, a, b) => {
          f.do(k.call(k.fnRef(f.id, B, A), k.local(b), k.local(a)));
        });
        m.item("swap", false, swap);
        m.fn("main", { exported: true }, (f) => f.do(k.call(k.fnRef(swap, k.t.i32, k.t.str), k.i32(1), k.str("a"))));
      }),
    );
    expect(result.names).toEqual(["main", "swap<i32, string>", "swap<string, i32>"]);
  });

  test("a long chain of generic functions is no recursion", () => {
    const length = MAX_NESTING * 3;
    const result = runValid(
      program((k, m) => {
        let next: DefId | null = null;
        for (let i = 0; i < length; i++) {
          const callee: DefId | null = next;
          next = m.item(
            `f${i}`,
            false,
            generic(k, m.id, null, `f${i}`, { of: ["T"], sig: (T) => ({ params: [["value", T]], ret: k.t.unit }) }, (T) => (f, value) => {
              if (callee !== null) f.do(k.call(k.fnRef(callee, T), k.local(value)));
            }),
          );
        }
        const last = next;
        m.fn("main", { exported: true }, (f) => void (last !== null && f.do(k.call(k.fnRef(last, k.t.i32), k.i32(1)))));
      }),
    );
    expect(result.names.length).toBe(length + 1);
  });
});

describe("recursion without end", () => {
  /** `grow<T>(value: T): void { grow<T[]>([value]); … }` with `calls` such calls. */
  function growing(calls: number): Sample {
    return program((k, m) => {
      const grow = generic(k, m.id, null, "grow", { of: ["T"], sig: (T) => ({ params: [["value", T]], ret: k.t.unit }) }, (T) => (f, value) => {
        for (let i = 0; i < calls; i++) {
          let ty: TyId = T;
          let arg = k.local(value);
          for (let depth = 0; depth <= i; depth++) {
            arg = k.array(ty, arg);
            ty = k.t.array(ty);
          }
          f.do(k.call(k.b.fnRef(f.id, at(100 + i), [ty]), arg));
        }
      });
      m.item("grow", false, grow);
      m.fn("main", { exported: true }, (f) => f.do(k.call(k.fnRef(grow, k.t.i32), k.i32(1))));
    });
  }

  test("is reported at the reference that passes the bound", () => {
    const { diagnostics, names } = runRejected(growing(1), "MT7040");
    expect(diagnostics[0]?.primary).toEqual(at(100));
    expect(diagnostics[0]?.message).toContain("`grow`");
    expect(diagnostics[0]?.notes).toEqual(["the type arguments are `T = i32`, then `T = i32[]`, then `T = i32[][]`, and so on"]);
    expect(names.length).toBe(MAX_NESTING + 1);
  });

  test("with several calls is reported once, after work linear in the bound", () => {
    const { names } = runRejected(growing(3), "MT7040");
    expect(names.length).toBeLessThanOrEqual(3 * MAX_NESTING + 1);
  });

  test("through another function and through a lambda", () => {
    runRejected(
      program((k, m) => {
        const spec = { of: ["T"], sig: (T: TyId) => ({ params: [["value", T] as const], ret: k.t.unit }) };
        // function f<T>(value: T) { const again = () => f<T[]>([value]); again(); }
        const f = generic(k, m.id, null, "f", spec, (T) => (g, value) => {
          g.do(k.call(g.arrow("again", [], k.t.unit, () => k.call(k.fnRef(g.id, k.t.array(T)), k.array(T, k.local(value))))));
        });
        m.item("f", false, f);
        m.fn("main", { exported: true }, (g) => g.do(k.call(k.fnRef(f, k.t.str), k.str(""))));
      }),
      "MT7040",
    );
  });
});

describe("nested functions", () => {
  test("a lambda that captures a local of type T", () => {
    const result = runValid(
      program((k, m) => {
        const keep = generic(k, m.id, null, "keep", { of: ["T"], sig: (T) => ({ params: [["value", T]], ret: k.t.fn([], T) }) }, (T) => (f, value) => {
          const held = f.const("held", k.local(value));
          f.return(f.arrow("get", [], T, () => k.local(held)));
        });
        m.item("keep", false, keep);
        m.fn("main", { exported: true }, (f) => {
          f.do(k.call(k.call(k.fnRef(keep, k.t.i32), k.i32(1))));
          f.do(k.call(k.call(k.fnRef(keep, k.t.str), k.str("a"))));
        });
      }),
    );
    expect(result.names).toEqual(["main", "keep<i32>", "keep<string>", "keep<i32>.get", "keep<string>.get"]);
    expect(result.print("keep<string>")).toBe(["function keep@3(value#2: string): () => string {", "  const held#3: string = value#2", "  return lambda(get@5)", "}"].join("\n"));
    expect(result.print("keep<string>.get")).toBe(["lambda get@5(): string in keep@3 {", "  return held#3", "}"].join("\n"));
  });

  test("a generic nested function has one definition per argument list and containing instance", () => {
    const result = runValid(
      program((k, m) => {
        const outer = generic(k, m.id, null, "outer", { of: ["T"], sig: (T) => ({ params: [["value", T]], ret: k.t.unit }) }, (T) => (f, value) => {
          // function both<U>(other: U): void { value; both<U>(other); }
          const both = generic(k, m.id, f.id, "both", { of: ["U"], sig: (U) => ({ params: [["other", U]], ret: k.t.unit }) }, (U) => (g, other) => {
            g.do(k.local(value));
            g.do(k.call(k.lambda(g.id, U), k.local(other)));
          });
          f.do(k.call(k.lambda(both, T), k.local(value)));
          f.do(k.call(k.lambda(both, k.t.bool), k.b.bool(true, SPAN)));
          f.do(k.call(k.lambda(both, k.t.bool), k.b.bool(false, SPAN)));
        });
        m.item("outer", false, outer);
        m.fn("main", { exported: true }, (f) => {
          f.do(k.call(k.fnRef(outer, k.t.i32), k.i32(1)));
          f.do(k.call(k.fnRef(outer, k.t.bool), k.b.bool(true, SPAN)));
        });
      }),
    );
    expect(result.names.filter((name) => name.includes("."))).toEqual(["outer<i32>.both<i32>", "outer<i32>.both<boolean>", "outer<boolean>.both<boolean>"]);
    expect(result.print("outer<i32>.both<boolean>")).toBe(
      ["lambda both@5(other#2: boolean): void in outer@2 {", "  value#0", "  lambda(both@5)(other#2)", "}"].join("\n"),
    );
  });

  test("a local of a function that is not kept is not in the table", () => {
    const { mono } = runValid(
      program((k, m) => {
        m.fn("unused", { params: [["gone", k.t.i32]] }, (f) => void f.const("alsoGone", k.i32(1)));
        m.fn("main", { exported: true, params: [["kept", k.t.i32]] }, () => {});
      }),
    );
    expect([...mono.program.locals].map((local) => local.name)).toEqual(["kept"]);
  });
});

test("methods of a generic class are instantiated per type arguments of the receiver", () => {
  const result = runValid(
    program((k, m) => {
      const { t } = k;
      const box = (T: TyId): TyId => object(t, [field("items", t.array(T)), field("limit", t.i32)]);
      // class Box<T> { constructor(limit) {…}  get(at): T | undefined {…}  first() { return this.get(0); } }
      const make = generic(k, m.id, null, "Box", { of: ["T"], role: "constructor", sig: (T) => ({ params: [["limit", t.i32]], ret: box(T) }) }, (T) => (f, limit) => {
        f.return(k.object(box(T), { items: k.array(T), limit: k.local(limit) }));
      });
      const get = generic(k, m.id, null, "get", { of: ["T"], role: "method", sig: (T) => ({ params: [["this", box(T)], ["at", t.i32]], ret: t.option(T) }) }, () => (f, self, index) => {
        f.return(k.index(k.field(k.local(self), "items"), k.local(index)));
      });
      const first = generic(k, m.id, null, "first", { of: ["T"], role: "method", sig: (T) => ({ params: [["this", box(T)]], ret: t.option(T) }) }, (T) => (f, self) => {
        f.return(k.call(k.fnRef(get, T), k.local(self), k.i32(0)));
      });
      for (const [name, def] of [["Box", make], ["get", get], ["first", first]] as const) m.item(name, false, def);
      m.fn("main", { exported: true }, (f) => {
        const numbers = f.const("numbers", k.call(k.fnRef(make, t.i32), k.i32(2)));
        const names = f.const("names", k.call(k.fnRef(make, t.str), k.i32(3)));
        f.do(k.call(k.fnRef(first, t.i32), k.local(numbers)));
        f.do(k.call(k.fnRef(get, t.str), k.local(names), k.i32(1)));
      });
    }),
  );
  expect(result.names).toEqual(["main", "Box<i32>", "Box<string>", "first<i32>", "get<string>", "get<i32>"]);
  expect(result.print("get<string>")).toContain("method get@5(this#");
  expect(result.print("get<string>")).toContain("): string | undefined {");
});

describe("tables", () => {
  test("module-level bindings, extern definitions, items, exports and initialisers", () => {
    const k = new Kit("solid");
    const { t, b } = k;
    const host = b.declareModule({ file: SPAN.file, name: "host", kind: "extern" });
    const extern = { module: host, span: SPAN } as const;
    const unusedFn = b.externFn({ ...extern, name: "unusedFn", params: [], ret: t.unit, async: false });
    const read = b.externFn({ ...extern, name: "read", params: [{ name: "key", ty: t.str }], ret: t.i32, async: false });
    const volume = b.externGlobal({ ...extern, name: "volume", ty: t.i32, mutable: true });
    const exports = new Map([["unusedFn", unusedFn], ["read", read], ["volume", volume]]);
    b.finishModule(host, { items: [unusedFn, read, volume], init: null, exports, imports: [] });

    const lib = k.module("lib");
    const table = lib.global("table", t.array(t.i32));
    const id = identity(k, lib, true);
    lib.fn("unused", { exported: true }, () => {});
    lib.finish((f) => f.add(b.globalInit(table, k.array(t.i32, k.call(k.fnRef(read), k.str("a"))), SPAN)), [host]);

    const main = k.module("main");
    const state = main.global("state", t.i32, { mutable: true, exported: true });
    identity(k, main, true);
    main.fn("step", { exported: true }, (f) => f.do(k.set(k.global(state), k.call(k.fnRef(id, t.i32), k.global(volume)))));
    main.finish((f) => f.add(b.globalInit(state, k.i32(0), SPAN)), [lib.id, host]);
    const result = runValid(k.sample("tables", { kind: "headless", module: main.id }));

    const { program } = result.mono;
    const named = (ids: Iterable<DefId>): string[] => [...ids].map((def) => result.name(def));
    expect(named(result.defs.map((def) => def.id))).toEqual(["init", "table", "read", "init", "state", "step", "identity<i32>", "volume"]);
    const modules = [...program.modules].map((m) => ({ name: m.name, items: named(m.items), exports: [...m.exports].map(([name, def]) => `${name}=${result.name(def)}`), init: m.init, imports: [...m.imports] }));
    expect(modules).toEqual([
      { name: "host", items: ["read", "volume"], exports: ["read=read", "volume=volume"], init: null, imports: [] },
      // The instance of a generic function is an item of its module and has no exported name.
      { name: "lib", items: ["table", "identity<i32>"], exports: [], init: result.defs[0]?.id ?? null, imports: [host] },
      { name: "main", items: ["state", "step"], exports: ["state=state", "step=step"], init: result.defs[3]?.id ?? null, imports: [lib.id, host] },
    ]);
    expect(result.defs.flatMap((def) => (def.kind === "fn" && def.exported ? [def.name] : []))).toEqual(["step"]);
  });

  test("an application starts from its component and not from the exports of its module", () => {
    const k = new Kit("solid");
    const m = k.module("main");
    m.fn("helper", { exported: true }, () => {});
    const app = m.fn("App", { ret: k.t.view }, (f) => f.return(k.solidText("hi")));
    m.finish();
    const result = runValid(k.sample("app", { kind: "app", module: m.id, component: app }));
    expect(result.names).toEqual(["App"]);
    const { entry } = result.mono.program;
    expect(entry.kind === "app" && result.name(entry.component)).toBe("App");
  });

  test("ids are dense and follow the order of first reach", () => {
    const { mono } = runValid(coreForms());
    const ids: number[] = [];
    walkProgram(mono.program, { enterExpr: (expr) => void ids.push(expr.id) });
    expect(ids.sort((a, b) => a - b)).toEqual(Array.from({ length: mono.program.exprCount }, (_, i) => i));
  });

  test("origins name the generic definition and its arguments", () => {
    const sample = languageForms();
    const { mono } = runValid(sample);
    for (const [id, { def, typeArgs }] of mono.origins.entries()) {
      const source = sample.program.defs.get(def);
      expect(source.name).toBe(mono.program.defs.get(id).name);
      expect(typeArgs.length).toBe(source.kind === "fn" ? source.typeParams.length : 0);
    }
  });
});

test("two runs give one text", () => {
  expect(run(languageForms()).text()).toBe(run(languageForms()).text());
  const sample = languageForms();
  expect(run(sample).text()).toBe(run(sample).text());
});

test("a program that is still generic is reported", () => {
  const { program: source, types } = program((k, m) => {
    const id = identity(k, m);
    m.fn("main", { exported: true }, (f) => f.do(k.call(k.fnRef(id, k.t.i32), k.i32(1))));
  });
  expect(genericRemains(source, types)).toEqual([
    "local value#0 has the type T2",
    "identity@1 has the type T2",
    "identity@1 has type parameters",
    "local 0 in identity@1 has the type T2",
    "T@2 is a type parameter",
    "fnRef 1 in main@3 has 1 type arguments",
  ]);
  expect(() => assertMonomorphic(source, types)).toThrow(CompilerBug);
});
