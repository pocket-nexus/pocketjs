// The callbacks of intrinsics, and the capabilities of host operations. No intrinsic has a
// lowering here: the functions are written against `lower/inline.ts` and `lower/program.ts`.

import { expect, test } from "bun:test";
import { lowerCallback, runCallback } from "../../../microts/compiler/lower/inline.ts";
import { operandValue, target } from "../../../microts/compiler/lower/binding.ts";
import type { HirIntrinsicExpr } from "../../../microts/compiler/hir/nodes.ts";
import { walkFn } from "../../../microts/compiler/hir/visit.ts";
import { op, rv } from "../../../microts/compiler/mir/construct.ts";
import type { Shared } from "../../../microts/compiler/lower/shared.ts";
import type { DefId } from "../../../microts/compiler/support/ids.ts";
import { compileWith } from "./kit.ts";

/** The one intrinsic a function calls with a callback. */
function intrinsicOf({ program }: Shared, def: DefId): HirIntrinsicExpr {
  const found: HirIntrinsicExpr[] = [];
  const fn = program.defs.get(def);
  if (fn.kind === "fn") walkFn(fn, { enterExpr: (expr) => void (expr.kind === "intrinsic" && found.push(expr)) });
  const [only, other] = found;
  if (only === undefined || other !== undefined) throw new Error("the function has one intrinsic");
  return only;
}

// A parameter of function type keeps each function out of the exports, so its body is not lowered.
const SOURCE = `
  export function inline(xs: i32[], k: i32, no: () => void): i32 {
    let t: i32 = 0;
    xs.forEach((v) => { if (v > k) return; t += v; });
    return t;
  }
  export function mapped(xs: i32[], no: () => void): i32[] { return xs.map((v, i) => v * 10 + i); }
  function double(v: i32): i32 { return v * 2; }
  export function named(xs: i32[], no: () => void): i32[] { return xs.map(double); }
`;

test("an inline lambda is expanded with its parameters bound to the arguments", () => {
  const { call } = compileWith(SOURCE, {}, ({ shared, names, fn }) => {
    const { i32 } = shared.types;
    fn("twoRounds", [{ name: "a", ty: i32 }, { name: "b", ty: i32 }], { kind: "value", ty: i32 }, (cx, a, b) => {
      cx.declare(names.local("t"), rv.use(cx.f.i32(0)));
      cx.bind(names.local("k"), operandValue(cx.f.i32(5)));
      const callback = lowerCallback(cx, intrinsicOf(shared, names.def("inline")), 1);
      runCallback(cx, callback, [target(a), operandValue(cx.f.i32(0))], null);
      runCallback(cx, callback, [target(b), operandValue(cx.f.i32(1))], null);
      const t = cx.lookup(names.local("t"));
      cx.f.ret(t.kind === "target" ? op.read(t.base) : null);
    });
  });
  expect(call("twoRounds", "3", "4")).toBe("7");
  expect(call("twoRounds", "3", "9")).toBe("3");
});

test("a callback gives its value to a place, and takes the arguments it has parameters for", () => {
  const { call } = compileWith(SOURCE, {}, ({ shared, names, fn }) => {
    const { i32 } = shared.types;
    for (const name of ["mapped", "named"]) {
      fn(`run_${name}`, [{ name: "a", ty: i32 }], { kind: "value", ty: i32 }, (cx, a) => {
        const into = cx.slot(i32);
        runCallback(cx, lowerCallback(cx, intrinsicOf(shared, names.def(name)), 1), [target(a), operandValue(cx.f.i32(4))], into);
        cx.f.ret(op.read(into));
      });
    }
  });
  expect(call("run_mapped", "3")).toBe("34");
  expect(call("run_named", "3")).toBe("6");
});

test("a program has the host capability when a body uses a host operation", () => {
  const source = `export function f(): i32 { return 1; }`;
  const hostCaps = (log: boolean) => {
    const lowered = compileWith(source, {}, ({ shared, fn }) =>
      void fn("say", [], { kind: "value", ty: shared.types.unit }, (cx) => {
        if (log) cx.f.eval(rv.rt("host.log", [cx.f.str("hi")], shared.types.unit));
        cx.f.ret();
      }),
    );
    lowered.call("say");
    return { logs: lowered.host.logs, caps: [...lowered.program.caps].filter(({ kind }) => kind.kind === "host").length };
  };
  expect(hostCaps(true)).toEqual({ logs: ["hi"], caps: 1 });
  expect(hostCaps(false)).toEqual({ logs: [], caps: 0 });
});
