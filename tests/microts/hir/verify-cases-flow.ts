// Verifier cases for the order in which the nodes of a function run: blocks, paths and labels.

import type { HirExpr, HirStmt, HirSwitchClause } from "../../../microts/compiler/hir/nodes.ts";
import type { LocalId } from "../../../microts/compiler/support/ids.ts";
import { type FnKit, type FnSpec, Kit, SPAN } from "./kit.ts";
import { bodyCase, inFn, type RuleCase } from "./verify-kit.ts";

const bool = (k: Kit, value = true): HirExpr => k.b.bool(value, SPAN);
const block = (f: FnKit, k: Kit, body: () => void): void => f.add(k.b.stmt("block", { block: f.block(body) }, SPAN));
/** `if (open) … else …`, where `open` is a variable: both ways are possible. */
const when = (f: FnKit, k: Kit, then: () => void, otherwise?: () => void, cond = k.local(f.var("open", bool(k)))): void =>
  f.add(k.b.stmt("if", { cond, then: f.block(then), else: otherwise === undefined ? null : f.block(otherwise) }, SPAN));
const loop = (f: FnKit, k: Kit, body: () => void, cond = bool(k)): HirStmt => k.b.stmt("while", { cond, body: f.block(body) }, SPAN);
const jump = (f: FnKit, k: Kit, kind: "break" | "continue", label: string | null = null): void => f.add(k.b.stmt(kind, { label }, SPAN));
const labeled = (k: Kit, label: string, body: HirStmt): HirStmt => k.b.stmt("labeled", { label, body }, SPAN);
/** `let x: i32;` */
function unset(f: FnKit, k: Kit, ty = k.t.i32): LocalId {
  const x = f.local("x", ty, "let", true);
  f.add(k.b.let(x, null, SPAN));
  return x;
}
const assign = (f: FnKit, k: Kit, x: LocalId): void => f.do(k.set(k.local(x), k.i32(1)));

const clause = (f: FnKit, tests: readonly HirExpr[], fallsThrough: boolean, body: () => void): HirSwitchClause => ({ tests, isDefault: tests.length === 0, body: f.block(body), fallsThrough, span: SPAN });
const switchOn = (f: FnKit, k: Kit, clauses: readonly HirSwitchClause[], exhaustive = false, scrutinee = k.i32(1)): void => f.add(k.b.stmt("switch", { scrutinee, exhaustive, clauses }, SPAN));

const scopeRules: readonly RuleCase[] = [
  bodyCase(
    "local-scope",
    "a local is read after its block",
    (f, k) => {
      const x = f.const("x", k.i32(1));
      block(f, k, () => f.do(k.local(x)));
    },
    (f, k) => {
      let x: LocalId | undefined;
      block(f, k, () => void (x = f.const("x", k.i32(1))));
      if (x !== undefined) f.do(k.local(x));
    },
  ),
  bodyCase(
    "local-scope",
    "a local is read before its declaration",
    (f, k) => f.do(k.local(f.const("x", k.i32(1)))),
    (f, k) => {
      const x = f.local("x", k.t.i32, "let");
      f.do(k.local(x));
      f.add(k.b.let(x, k.i32(1), SPAN));
    },
  ),
  bodyCase(
    "local-scope",
    "a function that captures a local of a block is created outside of it",
    (f, k) => {
      // A function may name what is declared after it, and run later.
      const x = f.local("x", k.t.i32, "let");
      f.const("read", f.arrow("read", [], k.t.i32, () => k.local(x)));
      f.add(k.b.let(x, k.i32(1), SPAN));
    },
    (f, k) => {
      const x = f.local("x", k.t.i32, "let");
      block(f, k, () => f.add(k.b.let(x, k.i32(1), SPAN)));
      f.do(f.arrow("read", [], k.t.i32, () => k.local(x)));
    },
  ),
  bodyCase(
    "local-scope",
    "a local of a switch is read after it",
    (f, k) => {
      const x = f.local("x", k.t.i32, "let", true);
      const use = (): void => {
        f.add(k.b.let(x, k.i32(1), SPAN));
        assign(f, k, x);
      };
      switchOn(f, k, [clause(f, [k.i32(1)], false, use)]);
    },
    (f, k) => {
      const x = f.local("x", k.t.i32, "let");
      switchOn(f, k, [clause(f, [k.i32(1)], false, () => f.add(k.b.let(x, k.i32(1), SPAN)))]);
      f.do(k.local(x));
    },
  ),
  bodyCase(
    "local-scope",
    "a local of a clause is used in the next one",
    (f, k) => {
      const x = f.local("x", k.t.i32, "let", true);
      f.add(k.b.let(x, k.i32(0), SPAN));
      switchOn(f, k, [clause(f, [k.i32(1)], true, () => assign(f, k, x)), clause(f, [], false, () => assign(f, k, x))]);
    },
    (f, k) => {
      const x = f.local("x", k.t.i32, "let", true);
      switchOn(f, k, [clause(f, [k.i32(1)], true, () => f.add(k.b.let(x, k.i32(1), SPAN))), clause(f, [], false, () => assign(f, k, x))]);
    },
  ),
  bodyCase(
    "local-scope",
    "the variable of a loop is read after it",
    (f, k) => {
      const item = f.local("item", k.t.i32, "binder");
      f.add(k.b.stmt("forOf", { binder: item, iterable: k.array(k.t.i32), body: f.block(() => f.do(k.local(item))) }, SPAN));
    },
    (f, k) => {
      const item = f.local("item", k.t.i32, "binder");
      f.add(k.b.stmt("forOf", { binder: item, iterable: k.array(k.t.i32), body: f.block(() => {}) }, SPAN));
      f.do(k.local(item));
    },
  ),
  bodyCase("label-unique", "a label is inside a statement of the same label", (f, k) => f.add(labeled(k, "a", labeled(k, "b", loop(f, k, () => {})))), (f, k) => f.add(labeled(k, "a", labeled(k, "a", loop(f, k, () => {}))))),
];

const unsetRules: readonly RuleCase[] = [
  bodyCase(
    "local-unset",
    "one branch assigns the local",
    (f, k) => {
      const x = unset(f, k);
      when(f, k, () => assign(f, k, x), () => assign(f, k, x));
      f.do(k.local(x));
    },
    (f, k) => {
      const x = unset(f, k);
      when(f, k, () => assign(f, k, x));
      f.do(k.local(x));
    },
  ),
  bodyCase(
    "local-unset",
    "the body of a loop may not run",
    (f, k) => {
      const x = unset(f, k);
      f.add(loop(f, k, () => {
        assign(f, k, x);
        jump(f, k, "break");
      }));
      f.do(k.local(x));
    },
    (f, k) => {
      const x = unset(f, k);
      const open = f.var("open", bool(k));
      f.add(loop(f, k, () => assign(f, k, x), k.local(open)));
      f.do(k.local(x));
    },
  ),
  bodyCase(
    "local-unset",
    "a local is read in its own assignment",
    (f, k) => {
      const x = f.var("x", k.i32(1));
      f.do(k.set(k.local(x), k.local(x)));
    },
    (f, k) => {
      const x = unset(f, k);
      f.do(k.set(k.local(x), k.local(x)));
    },
  ),
  bodyCase(
    "local-unset",
    "a compound assignment reads the local",
    (f, k) => {
      // A local of an option type starts as an absent value.
      const x = unset(f, k, k.t.option(k.t.i32));
      f.do(k.local(x));
    },
    (f, k) => f.do(k.set(k.local(unset(f, k)), k.i32(1), "add")),
  ),
  bodyCase(
    "local-unset",
    "the right side of && assigns the local",
    (f, k) => {
      const x = unset(f, k);
      const open = f.var("open", bool(k));
      const test = k.b.expr("logical", { op: "and", left: k.local(open), right: k.bin("eq", k.set(k.local(x), k.i32(1)), k.i32(1)) }, k.t.bool, SPAN);
      when(f, k, () => f.do(k.local(x)), undefined, test);
    },
    (f, k) => {
      const x = unset(f, k);
      const open = f.var("open", bool(k));
      const test = k.b.expr("logical", { op: "and", left: k.local(open), right: k.bin("eq", k.set(k.local(x), k.i32(1)), k.i32(1)) }, k.t.bool, SPAN);
      when(f, k, () => {}, () => f.do(k.local(x)), test);
    },
  ),
];

/** A lambda with an `i32` result and the given body. */
const resulting = (body: (f: FnKit, k: Kit) => void, spec: FnSpec = {}) => () => inFn((f, k) => f.lambda("value", { ret: k.t.i32, ...spec }, (g) => body(g, k)));
const give = (f: FnKit, k: Kit): void => f.return(k.i32(1));
const phase = (k: Kit, label: string): HirExpr => k.b.enumLit(k.t.internEnum(["idle", "busy"]), label, SPAN);

const pathRules: readonly RuleCase[] = [
  { rule: "return-missing", when: "one branch returns", valid: resulting((f, k) => when(f, k, () => give(f, k), () => give(f, k))), broken: resulting((f, k) => when(f, k, () => give(f, k))) },
  {
    rule: "return-missing",
    when: "a loop is left by a break",
    valid: resulting((f, k) => f.add(loop(f, k, () => {}))),
    broken: resulting((f, k) => f.add(loop(f, k, () => when(f, k, () => jump(f, k, "break"))))),
  },
  {
    rule: "return-missing",
    when: "a switch has no clause for the other values",
    valid: resulting((f, k) => switchOn(f, k, [clause(f, [phase(k, "idle")], false, () => give(f, k)), clause(f, [phase(k, "busy")], false, () => give(f, k))], true, k.local(f.const("phase", phase(k, "idle"))))),
    broken: resulting((f, k) => switchOn(f, k, [clause(f, [phase(k, "idle")], false, () => give(f, k))], false, k.local(f.const("phase", phase(k, "idle"))))),
  },
  {
    rule: "return-missing",
    when: "a break leaves a labelled block",
    valid: resulting((f, k) => f.add(k.b.stmt("throw", { value: k.str("none") }, SPAN))),
    broken: resulting((f, k) => {
      const inner = k.b.stmt("block", { block: f.block(() => when(f, k, () => jump(f, k, "break", "out"), () => give(f, k))) }, SPAN);
      f.add(labeled(k, "out", inner));
    }),
  },
  bodyCase(
    "switch-fallthrough",
    "a clause without a break is said to end",
    (f, k) => switchOn(f, k, [clause(f, [k.i32(1)], false, () => jump(f, k, "break")), clause(f, [], false, () => {})]),
    (f, k) => switchOn(f, k, [clause(f, [k.i32(1)], false, () => {}), clause(f, [], false, () => {})]),
  ),
  bodyCase(
    "switch-fallthrough",
    "a clause with a break is said to go on",
    (f, k) => switchOn(f, k, [clause(f, [k.i32(1)], true, () => {}), clause(f, [], true, () => jump(f, k, "break"))]),
    (f, k) => switchOn(f, k, [clause(f, [k.i32(1)], true, () => jump(f, k, "break")), clause(f, [], false, () => {})]),
  ),
];

export const flowCases: readonly RuleCase[] = [...scopeRules, ...unsetRules, ...pathRules];
