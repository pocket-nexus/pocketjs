// Matches of the guest against three matchers: one that follows the specification over the
// syntax tree, the plan of the direct form, and a machine over the encoded tables.

import { expect, test } from "bun:test";
import { type Decision, type DirectPlan, planDirect } from "../../../microts/compiler/regexp/direct.ts";
import { factsOf } from "../../../microts/compiler/regexp/facts.ts";
import type { Matcher } from "../../../microts/compiler/regexp/matcher.ts";
import { Op, RunMode } from "../../../microts/compiler/regexp/table-format.ts";
import { encodeTable } from "../../../microts/compiler/regexp/table.ts";
import { caseEquality, checkGrowth, compareHoles, compareMatches, guestMatch, shown } from "./differential.ts";
import { patternOf } from "./patterns.ts";
import { PlanMatcher } from "./plan-matcher.ts";
import { TableMachine } from "./table-machine.ts";

test.each([1, 2, 3, 4])("matches agree with the guest, seed %p", (seed) => {
  const { differences, cases, directCases, tableCases, plannedCases, limited } = compareMatches(seed, 700, 8);
  expect(differences).toEqual([]);
  expect(cases).toBeGreaterThan(3000);
  expect(directCases).toBeGreaterThan(cases / 3);
  expect(plannedCases).toBeGreaterThan(directCases * 0.9);
  expect(tableCases + limited).toBeGreaterThan(cases * 0.9);
});

test("run-time text agrees with the escaped text on the guest", () => {
  const { differences, cases } = compareHoles(1, 1400, 6);
  expect(differences).toEqual([]);
  expect(cases).toBeGreaterThan(2000);
});

test("steps grow as the plan says", () => {
  const { differences, cases } = checkGrowth(1, 500);
  expect(differences).toEqual([]);
  expect(cases).toBeGreaterThan(500);
});

// The comparisons above find a wrong plan or table only when these do.

test.each([
  [/^a*ab/, "aab", { kind: "giveBack", width: 1 }, { kind: "untilFailure" }],
  [/^a*?ab/, "aab", { kind: "takeMore", width: 1 }, { kind: "least" }],
  [/^(?:a|ab)c/, "abc", { kind: "retryArms" }, { kind: "firstArm" }],
  [/^(?:ab*)?abc/, "abc", { kind: "retryOptional" }, { kind: "untilFailure" }],
] as const)("%p with a decision that is too early differs", (literal, input, right, wrong) => {
  const pattern = patternOf(literal).resolved;
  const plan = planDirect(pattern.root);
  if (plan.kind === "blocked") throw new Error(plan.blocker.reason);
  const { anchored } = factsOf(pattern);
  const run = (decisions: ReadonlyMap<Matcher, Decision>): string => {
    const used: DirectPlan = { kind: "plan", decisions };
    return shown(new PlanMatcher(pattern, pattern.root, used, anchored).match(input, 0));
  };
  const guest = guestMatch(literal.source, literal.flags, input, 0);
  expect([...plan.decisions.values()].map(({ kind }): string => kind)).toContain(right.kind);
  expect(run(plan.decisions)).toBe(guest);
  expect(run(new Map([...plan.decisions].map(([node, decision]) => [node, decision.kind === right.kind ? wrong : decision])))).not.toBe(guest);
});

test("a table with a run that keeps its characters differs", () => {
  const { root } = patternOf(/^a*ab/).resolved;
  const table = encodeTable(root, false);
  if (table.kind === "tooLarge") throw new Error(table.limit);
  const match = (bytes: Uint8Array): string => {
    const found = new TableMachine(bytes, { equal: caseEquality(false), maxRetries: 1000 }).match("aab", 0, 0, []);
    return found === "limit" ? found : shown(found);
  };
  expect(match(table.bytes)).toBe("0..3");
  const at = table.bytes.findIndex((byte, i) => byte === Op.run && table.bytes[i + 1] === RunMode.giveBack);
  expect(at).toBeGreaterThan(0);
  expect(match(table.bytes.map((byte, i) => (i === at + 1 ? RunMode.keep : byte)))).toBe("no match");
});
