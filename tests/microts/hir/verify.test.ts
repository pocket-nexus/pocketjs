import { describe, expect, test } from "bun:test";
import { exprKinds } from "../../../microts/compiler/hir/kinds.ts";
import { assertHirValid, HIR_CORE_RULES, verifyHir } from "../../../microts/compiler/hir/verify.ts";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import { Kit, SPAN } from "./kit.ts";
import { rejected, validSamples } from "./samples.ts";
import { scopeCases } from "./verify-cases-scope.ts";
import { tableCases } from "./verify-cases-tables.ts";
import { typingCases } from "./verify-cases-typing.ts";
import { brokenRules, inFn } from "./verify-kit.ts";

const cases = [...tableCases, ...scopeCases, ...typingCases];

describe("samples", () => {
  for (const sample of validSamples()) {
    test(sample.name, () => expect(verifyHir(sample.program, sample.types)).toEqual([]));
  }
});

describe("rules", () => {
  for (const { rule, when, valid, broken, options } of cases) {
    test(`${rule}: ${when}`, () => {
      expect(brokenRules(valid(), options)).toEqual([]);
      expect(brokenRules(broken(), options)).toEqual([rule]);
    });
  }

  test("every rule has a case", () => {
    const covered = new Set<string>(cases.map((c) => c.rule));
    const rules = [...HIR_CORE_RULES, ...exprKinds.filter((kind) => kind.includes("."))];
    expect(rules.filter((rule) => !covered.has(rule))).toEqual([]);
  });
});

test("error nodes and types are permitted with a reported diagnostic", () => {
  const { program, types } = rejected();
  expect(brokenRules(rejected())).toEqual(["error-node"]);
  expect(verifyHir(program, types, { allowErrors: true })).toEqual([]);
});

test("an error in a part of a node silences the checks of the node", () => {
  const sample = inFn((_, k) => k.b.expr("binary", { op: "add", left: k.b.error(SPAN), right: k.str("a") }, k.t.i32, SPAN));
  expect(brokenRules(sample, { allowErrors: true })).toEqual([]);
});

test("with a reported diagnostic a declaration may be missing", () => {
  const sample = inFn((f, k) => k.local(f.local("x", k.t.i32, "let")));
  expect(brokenRules(sample, { allowErrors: true })).toEqual([]);
});

test("verifying a valid program adds no type", () => {
  for (const { program, types } of validSamples()) {
    const before = types.fn([types.never], types.never);
    verifyHir(program, types);
    expect(types.fn([types.never, types.never], types.never)).toBe((before + 1) as typeof before);
  }
});

test("a failed assertion names the rule and shows the node", () => {
  const k = new Kit("solid");
  const m = k.module("m");
  m.finish((f) => {
    for (let i = 0; i < 7; i++) f.do(k.bin("add", k.i32(i), k.str("a")));
  });
  const program = k.b.finish({ kind: "headless", module: m.id });
  let thrown: unknown;
  try {
    assertHirValid(program, k.t);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(CompilerBug);
  if (!(thrown instanceof CompilerBug)) return;
  expect(thrown.message).toBe('invalid HIR: 7 issues, first [binary-operands] binary: "add" takes two operands of one type, the left is i32; the type is string');
  expect(thrown.pass).toBe("hir/verify");
  expect(thrown.detail?.split("\n").slice(0, 2)).toEqual([
    '[binary-operands] binary: "add" takes two operands of one type, the left is i32; the type is string (file 0, 0..1)',
    '    ((0 : i32) + ("a" : string) : i32)',
  ]);
  expect(thrown.detail).toEndWith("… and 2 more");
});
