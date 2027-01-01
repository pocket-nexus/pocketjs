// Verifier cases for declarations, references and control flow.

import type { HirExpr, HirStmt, HirSwitchClause } from "../../../microts/compiler/hir/nodes.ts";
import type { DefId, TyId } from "../../../microts/compiler/support/ids.ts";
import type { HirStmtFields } from "../../../microts/compiler/hir/builder.ts";
import { type FnKit, Kit, type ModuleKit, type Sample, SPAN } from "./kit.ts";
import { bodyCase, exprCase, inFn, type RuleCase } from "./verify-kit.ts";

/** A module with the globals `n: i32` and `s: string`, both initialised after `body`. */
function withGlobals(body: (f: FnKit, k: Kit, n: DefId, m: ModuleKit) => void, { init = true } = {}): Sample {
  const k = new Kit("solid");
  const m = k.module("m");
  const n = m.global("n", k.t.i32);
  m.finish((f) => {
    if (init) f.add(k.b.globalInit(n, k.i32(0), SPAN));
    body(f, k, n, m);
  });
  return k.sample("globals", { kind: "headless", module: m.id });
}

const nothing = (): void => {};

/** A reference to the local `x` of `first` in the function `second`. */
function foreignLocal(): Sample {
  const k = new Kit("solid");
  const m = k.module("m");
  let x: HirExpr | undefined;
  m.fn("first", {}, (f) => {
    x = k.local(f.const("x", k.i32(1)));
  });
  m.fn("second", {}, (f) => {
    if (x !== undefined) f.do(x);
  });
  m.finish();
  return k.sample("foreign-local", { kind: "headless", module: m.id });
}

/** `switch (value)` over an option of `"idle" | "busy"`, with a label for both, and one for an absent value if `none`. */
function optionalPhases(f: FnKit, k: Kit, none: boolean): void {
  const def = k.t.internEnum(["idle", "busy"]);
  const absent = (): HirExpr => k.b.none(k.t.option(k.t.enumOf(def)), SPAN);
  const labels = ["idle", "busy"].map((label) => k.some(k.b.enumLit(def, label, SPAN)));
  switchOn(f, k, { scrutinee: absent(), exhaustive: true, clauses: [clause(f, k, none ? [...labels, absent()] : labels)] });
}

/** `switch (flag)` with the given labels. */
function flags(f: FnKit, k: Kit, labels: readonly boolean[], exhaustive: boolean): void {
  switchOn(f, k, { scrutinee: k.b.bool(true, SPAN), exhaustive, clauses: labels.map((label) => clause(f, k, [k.b.bool(label, SPAN)])) });
}

/** A nested generic function and a reference to it with the given type arguments. */
const nested = (typeArgs: (k: Kit) => TyId[], ty: (k: Kit) => TyId) => (): Sample =>
  inFn((f, k, m) => {
    const same = k.generic(m.id, f.id, "same", (T) => ({ params: [["x", T]], ret: T }), (g, _, x) => g.return(k.local(x)));
    return k.b.expr("lambda", { def: same, typeArgs: typeArgs(k) }, k.t.fn([ty(k)], ty(k)), SPAN);
  });

/** `second` refers to the lambda `inner`, which is nested in `first`. */
function foreignLambda(): Sample {
  const k = new Kit("solid");
  const m = k.module("m");
  let inner: HirExpr | undefined;
  m.fn("first", {}, (f) => {
    inner = f.lambda("inner", {}, nothing);
  });
  m.fn("second", {}, (f) => {
    if (inner !== undefined) f.do(inner);
  });
  m.finish();
  return k.sample("foreign-lambda", { kind: "headless", module: m.id });
}

const whileTrue = (f: FnKit, k: Kit, body: () => void): HirStmt => k.b.stmt("while", { cond: k.b.bool(true, SPAN), body: f.block(body) }, SPAN);
const labeled = (k: Kit, label: string, body: HirStmt): HirStmt => k.b.stmt("labeled", { label, body }, SPAN);
const jump = (f: FnKit, k: Kit, kind: "break" | "continue", label: string | null = null): void => f.add(k.b.stmt(kind, { label }, SPAN));

const clause = (f: FnKit, k: Kit, tests: readonly HirExpr[], isDefault = false): HirSwitchClause => ({ tests, isDefault, body: f.block(() => jump(f, k, "break")), fallsThrough: false, span: SPAN });
const switchOn = (f: FnKit, k: Kit, fields: HirStmtFields<"switch">): void => f.add(k.b.stmt("switch", fields, SPAN));

/** `switch (phase)` over `"idle" | "busy"` with a label per given variant. */
function phases(f: FnKit, k: Kit, labels: readonly string[], exhaustive: boolean): void {
  const def = k.t.internEnum(["idle", "busy"]);
  const scrutinee = k.local(f.const("phase", k.b.enumLit(def, "idle", SPAN)));
  switchOn(f, k, { scrutinee, exhaustive, clauses: labels.map((label) => clause(f, k, [k.b.enumLit(def, label, SPAN)])) });
}

export const scopeCases: readonly RuleCase[] = [
  {
    rule: "local-owner",
    when: "a function uses a local of a sibling",
    valid: () =>
      inFn((f, k) => {
        const x = f.const("x", k.i32(1));
        f.do(f.arrow("read", [], k.t.i32, () => k.local(x)));
      }),
    broken: foreignLocal,
  },
  {
    rule: "declare-owner",
    when: "a lambda declares a local of the function around it",
    valid: () => inFn((f, k) => f.lambda("inner", {}, (g) => void g.const("x", k.i32(1)))),
    broken: () =>
      inFn((f, k) => {
        const x = f.local("x", k.t.i32, "let");
        return f.lambda("inner", {}, (g) => g.add(k.b.let(x, k.i32(1), SPAN)));
      }),
  },
  bodyCase("declare-owner", "a statement declares a binder", (f, k) => void f.const("x", k.i32(1)), (f, k) => void f.const("x", k.i32(1), "binder")),
  bodyCase(
    "declare-owner",
    "a variable of a loop header is declared in a body",
    (f, k) => f.add(k.b.stmt("for", { init: [k.b.let(f.local("i", k.t.i32, "loop", true), k.i32(0), SPAN)], cond: null, step: null, body: f.block(nothing) }, SPAN)),
    (f, k) => f.add(k.b.let(f.local("i", k.t.i32, "loop", true), k.i32(0), SPAN)),
  ),
  bodyCase(
    "declare-once",
    "two statements declare one local",
    (f, k) => void f.const("x", k.i32(1)),
    (f, k) => f.add(k.b.let(f.const("x", k.i32(1)), k.i32(2), SPAN)),
  ),
  exprCase("declare-missing", "no statement declares the local", (k, f) => k.local(f.const("x", k.i32(1))), (k, f) => k.local(f.local("x", k.t.i32, "let"))),

  {
    rule: "global-init-place",
    when: "a lambda of the init function initialises the binding",
    valid: () => withGlobals(nothing),
    broken: () => withGlobals((f, k, n) => f.do(f.lambda("late", {}, (g) => g.add(k.b.globalInit(n, k.i32(0), SPAN)))), { init: false }),
  },
  {
    rule: "global-init-place",
    when: "a block of the init function initialises the binding",
    valid: () => withGlobals(nothing),
    broken: () => withGlobals((f, k, n) => f.add(k.b.stmt("block", { block: f.block(() => f.add(k.b.globalInit(n, k.i32(0), SPAN))) }, SPAN)), { init: false }),
  },
  { rule: "global-init-once", when: "a binding is initialised twice", valid: () => withGlobals(nothing), broken: () => withGlobals((f, k, n) => f.add(k.b.globalInit(n, k.i32(1), SPAN))) },
  { rule: "global-init-once", when: "a binding is never initialised", valid: () => withGlobals(nothing), broken: () => withGlobals(nothing, { init: false }) },
  {
    rule: "global-init-type",
    when: "the value has another type",
    valid: () => withGlobals(nothing),
    broken: () => withGlobals((f, k, n) => f.add(k.b.globalInit(n, k.str("0"), SPAN)), { init: false }),
  },

  {
    rule: "lambda-def",
    when: "a lambda of another function is created",
    valid: () =>
      inFn((f, k, m) => {
        // A nested function that refers to itself.
        const def = k.fn(m.id, f.id, "loop", { role: "lambda" }, (g) => g.do(k.b.lambda(g.id, SPAN)));
        return k.b.lambda(def, SPAN);
      }),
    broken: foreignLambda,
  },
  {
    rule: "lambda-def",
    when: "a function refers to one nested in its own nested function",
    valid: () =>
      inFn((f, k) => {
        // A nested function that refers to its sibling.
        const first = f.fn("first", {}, nothing);
        return f.lambda("second", {}, (g) => g.do(k.lambda(first)));
      }),
    broken: () =>
      inFn((f, k) => {
        let deep: DefId | undefined;
        f.fn("first", {}, (g) => void (deep = g.fn("deep", {}, nothing)));
        if (deep !== undefined) f.do(k.lambda(deep));
      }),
  },
  {
    rule: "lambda-def",
    when: "a lambda node names a module-level function",
    valid: () => inFn((f) => f.lambda("inner", {}, nothing)),
    broken: () => inFn((_, k, m) => k.lambda(m.fn("helper", {}, nothing))),
  },
  {
    rule: "fn-ref-def",
    when: "a reference names an init function",
    valid: () => inFn((_, k, m) => k.fnRef(m.fn("helper", {}, nothing))),
    broken: () => inFn((_, k, m) => k.fnRef(m.init)),
  },
  {
    rule: "global-def",
    when: "a binding reference names a function",
    valid: () => withGlobals((f, k, n) => f.do(k.global(n))),
    broken: () => inFn((_, k, m) => k.b.expr("global", { def: m.init }, k.t.i32, SPAN)),
  },
  {
    rule: "type-args",
    when: "a function without type parameters gets a type argument",
    valid: () => inFn((_, k, m) => k.fnRef(m.fn("helper", {}, nothing))),
    broken: () => inFn((_, k, m) => k.b.expr("fnRef", { def: m.fn("helper", {}, nothing), typeArgs: [k.t.i32] }, k.t.fn([], k.t.unit), SPAN)),
  },
  { rule: "type-args", when: "a nested generic function gets no type argument", valid: nested((k) => [k.t.i32], (k) => k.t.i32), broken: nested(() => [], (k) => k.t.i32) },
  { rule: "reference-type", when: "the type of a nested function is that of other type arguments", valid: nested((k) => [k.t.i32], (k) => k.t.i32), broken: nested((k) => [k.t.i32], (k) => k.t.str) },
  exprCase(
    "reference-type",
    "a local is read at another type",
    (k, f) => k.local(f.const("x", k.i32(1))),
    (k, f) => k.b.expr("local", { local: f.const("x", k.i32(1)) }, k.t.str, SPAN),
  ),
  {
    rule: "reference-type",
    when: "a function is referred to with another result",
    valid: () => inFn((_, k, m) => k.fnRef(m.fn("helper", {}, nothing))),
    broken: () => inFn((_, k, m) => k.b.expr("fnRef", { def: m.fn("helper", {}, nothing), typeArgs: [] }, k.t.fn([], k.t.i32), SPAN)),
  },

  bodyCase("break-target", "a break is in no loop", (f, k) => f.add(whileTrue(f, k, () => jump(f, k, "break"))), (f, k) => jump(f, k, "break")),
  bodyCase(
    "break-target",
    "a break names a missing label",
    (f, k) => f.add(labeled(k, "out", k.b.stmt("block", { block: f.block(() => jump(f, k, "break", "out")) }, SPAN))),
    (f, k) => f.add(whileTrue(f, k, () => jump(f, k, "break", "out"))),
  ),
  {
    rule: "break-target",
    when: "a break leaves a lambda",
    valid: () => inFn((f, k) => f.lambda("inner", {}, (g) => g.add(whileTrue(g, k, () => jump(g, k, "break"))))),
    broken: () => inFn((f, k) => f.add(whileTrue(f, k, () => f.do(f.lambda("inner", {}, (g) => jump(g, k, "break")))))),
  },
  bodyCase(
    "continue-target",
    "a continue is in a switch only",
    (f, k) => f.add(whileTrue(f, k, () => jump(f, k, "continue"))),
    (f, k) => switchOn(f, k, { scrutinee: k.i32(1), exhaustive: false, clauses: [{ ...clause(f, k, [k.i32(1)]), body: f.block(() => jump(f, k, "continue")) }] }),
  ),
  bodyCase(
    "continue-target",
    "a continue names a block",
    (f, k) => f.add(labeled(k, "a", labeled(k, "b", whileTrue(f, k, () => jump(f, k, "continue", "a"))))),
    (f, k) => f.add(whileTrue(f, k, () => f.add(labeled(k, "a", k.b.stmt("block", { block: f.block(() => jump(f, k, "continue", "a")) }, SPAN))))),
  ),
  {
    rule: "await-async",
    when: "a lambda of an async function awaits",
    valid: () => inFn((_, k) => k.await(frames(k))),
    broken: () => inFn((f, k) => f.lambda("inner", {}, (g) => g.do(k.await(frames(k))))),
  },
  bodyCase("return-type", "a function without a result returns a number", (f) => f.return(), (f, k) => f.return(k.i32(1))),
  { rule: "return-type", when: "a return lacks the value", valid: () => inFn((f, k) => f.return(k.b.unitLit(SPAN))), broken: () => inFn((f, k) => f.do(f.lambda("inner", { ret: k.t.i32 }, (g) => g.return()))) },

  bodyCase("switch-test", "a label is a variable", (f, k) => phases(f, k, ["idle"], false), (f, k) => {
    const x = f.const("x", k.i32(1));
    switchOn(f, k, { scrutinee: k.i32(1), exhaustive: false, clauses: [clause(f, k, [k.local(x)])] });
  }),
  bodyCase(
    "switch-test",
    "a label has another type",
    (f, k) => switchOn(f, k, { scrutinee: k.b.none(k.t.option(k.t.i32), SPAN), exhaustive: false, clauses: [clause(f, k, [k.b.coerce("some", k.i32(1), k.t.option(k.t.i32))])] }),
    (f, k) => switchOn(f, k, { scrutinee: k.i32(1), exhaustive: false, clauses: [clause(f, k, [k.str("1")])] }),
  ),
  bodyCase(
    "switch-default",
    "two clauses are the default",
    (f, k) => switchOn(f, k, { scrutinee: k.i32(1), exhaustive: false, clauses: [clause(f, k, [k.i32(1)]), clause(f, k, [], true)] }),
    (f, k) => switchOn(f, k, { scrutinee: k.i32(1), exhaustive: false, clauses: [clause(f, k, [], true), clause(f, k, [], true)] }),
  ),
  bodyCase("switch-exhaustive", "a variant has no label", (f, k) => phases(f, k, ["idle", "busy"], true), (f, k) => phases(f, k, ["idle"], true)),
  bodyCase("switch-exhaustive", "every variant has a label and the flag is false", (f, k) => phases(f, k, ["idle"], false), (f, k) => phases(f, k, ["idle", "busy"], false)),
  bodyCase("switch-exhaustive", "both booleans have a label and the flag is false", (f, k) => flags(f, k, [true, false], true), (f, k) => flags(f, k, [true, false], false)),
  bodyCase("switch-exhaustive", "one label is written twice", (f, k) => flags(f, k, [true, true], false), (f, k) => flags(f, k, [true, true], true)),
  bodyCase("switch-exhaustive", "the absent value has no label", (f, k) => optionalPhases(f, k, true), (f, k) => optionalPhases(f, k, false)),
  bodyCase(
    "switch-exhaustive",
    "labels cannot cover the integers",
    (f, k) => switchOn(f, k, { scrutinee: k.i32(1), exhaustive: false, clauses: [clause(f, k, [k.i32(1)])] }),
    (f, k) => switchOn(f, k, { scrutinee: k.i32(1), exhaustive: true, clauses: [clause(f, k, [k.i32(1)])] }),
  ),
  bodyCase(
    "for-init",
    "the header holds a return",
    (f, k) => f.add(k.b.stmt("for", { init: [k.b.let(f.local("i", k.t.i32, "loop", true), k.i32(0), SPAN)], cond: null, step: null, body: f.block(nothing) }, SPAN)),
    (f, k) => f.add(k.b.stmt("for", { init: [k.b.return(null, SPAN)], cond: null, step: null, body: f.block(nothing) }, SPAN)),
  ),
];

function frames(k: Kit): HirExpr {
  return k.b.expr("task.frames", { count: k.i32(1) }, k.t.task(k.t.unit), SPAN);
}
