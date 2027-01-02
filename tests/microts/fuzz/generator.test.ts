// The generator of random programs: one seed gives one program, and TypeScript accepts it.

import { describe, expect, test } from "bun:test";
import ts from "typescript";
import type { RtOp } from "../../../microts/compiler/mir/rtops.ts";
import { forEachStmt, rvalueOf } from "../../../microts/compiler/mir/visit.ts";
import type { DefId } from "../../../microts/compiler/support/ids.ts";
import { Batch } from "../../../microts/compiler/testing/fuzz/batch.ts";
import { runGuest } from "../../../microts/compiler/testing/fuzz/guest-script.ts";
import { jobOf } from "../../../microts/compiler/testing/fuzz/job.ts";
import { profileNamed, PROFILES } from "../../../microts/compiler/testing/fuzz/profiles.ts";
import { randomProgram } from "../../../microts/compiler/testing/fuzz/program.ts";
import { printProgram } from "../../../microts/compiler/testing/fuzz/tree.ts";

const sourceOf = (seed: number): string => printProgram(randomProgram(seed));

test("a seed gives one program", () => {
  const first = Array.from({ length: 60 }, (_, seed) => sourceOf(seed));
  // In another order, so that nothing one program leaves behind changes the next.
  const second = Array.from({ length: 60 }, (_, i) => sourceOf(59 - i)).reverse();
  expect(second).toEqual(first);
  expect(new Set(first).size).toBe(60);
});

test("a profile changes the program of a seed", () => {
  expect(new Set(PROFILES.map((profile) => printProgram(randomProgram(7, profile)))).size).toBe(PROFILES.length);
});

test("TypeScript accepts every program", () => {
  const sources = Array.from({ length: 250 }, (_, i) => sourceOf(5000 + i));
  const batch = new Batch(sources);
  expect(sources.flatMap((_, i) => batch.errorsOf(i).map((error) => `seed ${5000 + i}: ${error}`))).toEqual([]);
}, 60_000);

describe("the programs run", () => {
  const outcomes = Array.from({ length: 400 }, (_, i) => runGuest(jobOf(randomProgram(8000 + i))));

  test("most of them to the end of every function", () => {
    const ended = outcomes.filter((outcome) => outcome.kind === "observed" && !outcome.isTrap);
    expect(ended.length).toBeGreaterThan(200);
  });

  test("and every function shows the objects it can name", () => {
    const results = outcomes.flatMap((outcome) => (outcome.kind === "observed" ? outcome.lines.filter((line) => line.startsWith("result ")) : []));
    expect(results.filter((line) => line.endsWith(" []")).length).toBe(0);
  });
});

describe("the programs reach the decisions of the stages", () => {
  const COUNT = 60;
  const sourcesOf = (profile: string): readonly string[] => Array.from({ length: COUNT }, (_, i) => printProgram(randomProgram(8500 + i, profileNamed(profile))));
  /** What the compiler makes of the accepted programs of a profile. */
  const unitsOf = (profile: string) => {
    const batch = new Batch(sourcesOf(profile));
    return Array.from({ length: COUNT }, (_, i) => batch.compile(i)).flatMap((compiled) => (compiled.kind === "accepted" ? [compiled.built.unit] : []));
  };

  test("captured variables with a copy, with storage of their own and with none", () => {
    const storages = unitsOf("closures").flatMap(({ closures }) => [...(closures?.lambdas.values() ?? [])].flatMap(({ captures }) => captures.map(({ storage }) => storage)));
    for (const storage of ["copy", "own", "variable"] as const) expect(storages.filter((one) => one === storage).length).toBeGreaterThan(5);
  }, 20_000);

  test("generic definitions with several instances", () => {
    const counts = unitsOf("generics").map(({ mono }) => {
      const instances = new Map<DefId, number>();
      for (const { def, typeArgs } of mono?.origins ?? []) if (typeArgs.length > 0) instances.set(def, (instances.get(def) ?? 0) + 1);
      return Math.max(0, ...instances.values());
    });
    expect(counts.filter((count) => count > 1).length).toBeGreaterThan(COUNT / 10);
  }, 20_000);

  test("operations of the runtime on texts, numbers and arrays", () => {
    const ops = new Set<RtOp>();
    for (const { mir } of unitsOf("scalars")) {
      for (const { body } of mir.fns) {
        if (body === null) continue;
        forEachStmt(body, (node) => {
          const rvalue = rvalueOf(node);
          if (rvalue?.kind === "rt") ops.add(rvalue.op);
        });
      }
    }
    const count = (module: string): number => [...ops].filter((op) => op.startsWith(`${module}.`)).length;
    expect(count("text")).toBeGreaterThan(20);
    expect(count("math")).toBeGreaterThan(6);
    expect(count("num")).toBeGreaterThan(10);
    expect(count("seq")).toBeGreaterThan(8);
  }, 20_000);

  test("operands that a later operand writes", () => {
    const found = PROFILES.flatMap(({ name }) => sourcesOf(name)).filter(hasWrittenOperand);
    expect(found.length).toBeGreaterThan((COUNT * PROFILES.length) / 10);
  });
});

/** Whether an expression reads a variable and then calls a function that assigns it. */
function hasWrittenOperand(source: string): boolean {
  const file = ts.createSourceFile("program.ts", source, ts.ScriptTarget.Latest, true);
  const writes = new Map<string, ReadonlySet<string>>();
  let isFound = false;
  const declare = (name: ts.Node | undefined, body: ts.Node): void => {
    if (name !== undefined && ts.isIdentifier(name)) writes.set(name.text, assignedIn(body));
  };
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node)) declare(node.name, node);
    if (ts.isVariableDeclaration(node) && node.initializer !== undefined && ts.isArrowFunction(node.initializer)) declare(node.name, node.initializer);
    if (ts.isBinaryExpression(node) && !ts.isArrowFunction(node.right)) {
      const called = [...namesIn(node.right, true)].flatMap((name) => [...(writes.get(name) ?? [])]);
      isFound ||= called.some((name) => namesIn(node.left, false).has(name));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return isFound;
}

/** `isCalled`: the names of the functions that are called, else those of the variables. */
function namesIn(root: ts.Node, isCalled: boolean): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isCalled === (ts.isCallExpression(node.parent) && node.parent.expression === node)) names.add(node.text);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return names;
}

function assignedIn(root: ts.Node): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node) && ts.isIdentifier(node.left) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) names.add(node.left.text);
    if ((ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) && ts.isIdentifier(node.operand) && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) names.add(node.operand.text);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return names;
}
