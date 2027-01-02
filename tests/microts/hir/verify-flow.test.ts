// `completesNormally`: whether control can reach the end of a list of statements. With
// `decidedCondition` and `unreachedCode`: what the lowering leaves out by the same paths.

import { expect, test } from "bun:test";
import type { HirExpr, HirStmt } from "../../../microts/compiler/hir/nodes.ts";
import { completesNormally } from "../../../microts/compiler/hir/verify.ts";
import { decidedCondition, unreachedCode } from "../../../microts/compiler/hir/verify-flow.ts";
import { type FnKit, Kit, SPAN } from "./kit.ts";

/** Whether the body that `build` writes completes. */
function completes(build: (f: FnKit, k: Kit) => void): boolean {
  const k = new Kit("solid");
  const m = k.module("m");
  const f: { stmts: readonly HirStmt[] } = { stmts: [] };
  m.fn("subject", {}, (g) => void (f.stmts = g.block(() => build(g, k)).stmts));
  return completesNormally(k.t, f.stmts);
}

const jump = (k: Kit, kind: "break" | "continue", label: string | null = null): HirStmt => k.b.stmt(kind, { label }, SPAN);
const loop = (f: FnKit, k: Kit, cond: HirExpr, ...body: HirStmt[]): HirStmt => k.b.stmt("while", { cond, body: f.block(() => body.forEach((stmt) => f.add(stmt))) }, SPAN);
const yes = (k: Kit): HirExpr => k.b.bool(true, SPAN);
const open = (f: FnKit, k: Kit): HirExpr => k.local(f.var("open", yes(k)));

const cases: readonly (readonly [what: string, completes: boolean, build: (f: FnKit, k: Kit) => void])[] = [
  ["no statement", true, () => {}],
  ["an expression", true, (f, k) => f.do(k.i32(1))],
  ["a return", false, (f) => f.return()],
  ["a return and dead code", false, (f, k) => (f.return(), f.do(k.i32(1)))],
  ["a throw", false, (f, k) => f.add(k.b.stmt("throw", { value: k.str("a") }, SPAN))],
  ["a break of a statement around the list", false, (f, k) => f.add(jump(k, "break"))],
  ["a continue of a statement around the list", false, (f, k) => f.add(jump(k, "continue", "outer"))],
  ["a loop with a condition", true, (f, k) => f.add(loop(f, k, open(f, k)))],
  ["a loop without an end", false, (f, k) => f.add(loop(f, k, yes(k)))],
  ["a loop with a break", true, (f, k) => f.add(loop(f, k, yes(k), jump(k, "break")))],
  ["a loop whose inner loop has the break", false, (f, k) => f.add(loop(f, k, yes(k), loop(f, k, yes(k), jump(k, "break"))))],
  ["a loop whose inner loop breaks it by its label", true, (f, k) => f.add(k.b.stmt("labeled", { label: "a", body: loop(f, k, yes(k), loop(f, k, yes(k), jump(k, "break", "a"))) }, SPAN))],
  ["a do-while that returns", false, (f, k) => f.add(k.b.stmt("doWhile", { cond: open(f, k), body: f.block(() => f.return()) }, SPAN))],
  ["a do-while that continues to a false condition", true, (f, k) => f.add(k.b.stmt("doWhile", { cond: k.b.bool(false, SPAN), body: f.block(() => f.add(jump(k, "continue"))) }, SPAN))],
  ["a for without a condition", false, (f, k) => f.add(k.b.stmt("for", { init: [], cond: null, step: null, body: f.block(() => {}) }, SPAN))],
  ["a list that may be empty", true, (f, k) => f.add(k.b.stmt("forOf", { binder: f.local("x", k.t.i32, "binder"), iterable: k.array(k.t.i32), body: f.block(() => f.return()) }, SPAN))],
  ["an if whose branches both return", false, (f, k) => f.add(k.b.stmt("if", { cond: open(f, k), then: f.block(() => f.return()), else: f.block(() => f.return()) }, SPAN))],
  ["an if without an else", true, (f, k) => f.add(k.b.stmt("if", { cond: open(f, k), then: f.block(() => f.return()), else: null }, SPAN))],
];

for (const [what, expected, build] of cases) {
  test(`${what} ${expected ? "completes" : "does not complete"}`, () => {
    expect(completes(build)).toBe(expected);
  });
}

test("a condition of `true` and `false` is decided", () => {
  const k = new Kit("solid");
  k.module("m").fn("subject", {}, (f) => {
    const [yes, no, open] = [k.b.bool(true, SPAN), k.b.bool(false, SPAN), k.local(f.var("open", k.b.bool(true, SPAN)))];
    const not = (operand: HirExpr): HirExpr => k.not(operand);
    const logical = (op: "and" | "or", left: HirExpr, right: HirExpr): HirExpr => k.b.expr("logical", { op, left, right }, k.t.bool, SPAN);
    const decided: readonly (readonly [HirExpr, boolean | null])[] = [
      [yes, true],
      [not(yes), false],
      [open, null],
      [logical("and", open, no), false],
      [logical("or", open, yes), true],
      [logical("and", yes, open), null],
      [logical("or", not(no), open), true],
    ];
    expect(decided.map(([cond]) => decidedCondition(k.t, cond))).toEqual(decided.map(([, expected]) => expected));
  });
});

test("the operand of a decided condition, and what follows a jump, are not reached", () => {
  const k = new Kit("solid");
  k.module("m").fn("subject", {}, (f) => {
    const [left, right] = [k.i32(1), k.i32(2)];
    const choice = k.cond(k.b.bool(false, SPAN), left, right);
    const after = k.b.stmt("expr", { expr: k.i32(3) }, SPAN);
    const { stmts } = f.block(() => (f.do(choice), f.return(), f.add(after)));
    const found = unreachedCode(k.t, stmts);
    expect([left, right, choice, after].map((code) => found.has(code))).toEqual([true, false, false, true]);
  });
});
