// What a use needs of a pattern, and when `lastIndex` exists.

import { expect, test } from "bun:test";
import { unreachable } from "../../../microts/compiler/support/assert.ts";
import { NO_FLAGS, parseFlags, type PatternFlags } from "../../../microts/compiler/regexp/flags.ts";
import { type MatchReads, missingGlobal, needsOf, type RegExpUse, type RegExpUseKind } from "../../../microts/compiler/regexp/uses.ts";
import { random } from "../support/random.ts";
import { pick } from "./generate.ts";

const NOTHING: MatchReads = { groups: [], whole: false };
const WHOLE: MatchReads = { groups: [], whole: true };

function flagsOf(text: string): PatternFlags {
  const result = parseFlags(text);
  return result.kind === "flags" ? result.flags : NO_FLAGS;
}

function use(kind: RegExpUseKind): RegExpUse {
  switch (kind) {
    case "exec":
    case "match":
    case "matchAll":
    case "replace":
    case "replaceAll":
      return { kind, reads: WHOLE };
    default:
      return { kind };
  }
}

test.each([
  ["", [{ kind: "test" }], "test", []],
  ["g", [{ kind: "test" }], "span", []],
  ["", [{ kind: "search" }], "start", []],
  ["", [{ kind: "test" }, { kind: "search" }], "start", []],
  // `s.match(re) !== null`
  ["", [{ kind: "match", reads: NOTHING }], "test", []],
  ["", [{ kind: "match", reads: { groups: [2], whole: false } }], "test", [2]],
  ["", [{ kind: "exec", reads: { groups: "all", whole: true } }], "span", [1, 2, 3]],
  // With g the result holds whole matches only.
  ["g", [{ kind: "match", reads: { groups: "all", whole: true } }], "span", []],
  ["g", [{ kind: "replace", reads: { groups: [3], whole: false } }, { kind: "test" }], "span", [3]],
  ["", [{ kind: "split" }], "span", [1, 2, 3]],
  ["", [{ kind: "constant" }], "test", []],
] as const)("flags %p, uses %j: the result is %s", (flags, uses, result, groups) => {
  const needs = needsOf(flagsOf(flags), 3, uses);
  expect([needs.result, [...needs.groups]]).toEqual([result, [...groups]]);
});

const ALL_KINDS: readonly RegExpUseKind[] = ["test", "search", "exec", "match", "matchAll", "replace", "replaceAll", "split", "readLastIndex", "writeLastIndex"];

/** What a program sees of one use. */
function observe(pattern: RegExp, kind: RegExpUseKind, input: string): unknown {
  switch (kind) {
    case "test":
      return pattern.test(input);
    case "search":
      return input.search(pattern);
    case "exec":
      return pattern.exec(input)?.index;
    case "match":
      return input.match(pattern)?.join("|");
    case "matchAll":
      return pattern.global ? [...input.matchAll(pattern)].map((match) => match.index) : undefined;
    case "replace":
      return input.replace(pattern, "-");
    case "replaceAll":
      return pattern.global ? input.replaceAll(pattern, "-") : undefined;
    case "split":
      return input.split(pattern);
    case "readLastIndex":
      return pattern.lastIndex;
    case "writeLastIndex":
      pattern.lastIndex = 1;
      return undefined;
    case "constant":
      return pattern.source;
    default:
      return unreachable(kind, "use");
  }
}

/** Whether the uses in this order see another value than they would on a new pattern each. */
function showsState(text: string, flags: string, kinds: readonly RegExpUseKind[], input: string): boolean {
  const kept = new RegExp(text, flags);
  return kinds.some((kind) => String(observe(kept, kind, input)) !== String(observe(new RegExp(text, flags), kind, input)));
}

const INPUTS = ["aab", "abab", "baa", "", "b"];

test("without state every order of uses gives what new patterns give", () => {
  const draw = random(3);
  let stateless = 0;
  for (let round = 0; round < 20_000; round++) {
    const flags = pick(draw, ["", "g", "y", "gy"]);
    const pool = Array.from({ length: 1 + draw(3) }, () => pick(draw, ALL_KINDS));
    const order = Array.from({ length: 2 + draw(5) }, () => pick(draw, pool));
    if (needsOf(flagsOf(flags), 0, pool.map(use)).state !== undefined) continue;
    stateless++;
    const [text, input] = [pick(draw, ["a", "b", "a*", "ab"]), pick(draw, INPUTS)];
    if (showsState(text, flags, order, input)) throw new Error(`/${text}/${flags} on ${input}: ${order.join(", ")}`);
  }
  expect(stateless).toBeGreaterThan(5000);
});

test("state exists only where two uses in a row can show it", () => {
  for (const flags of ["", "g", "y", "gy"]) {
    for (const kind of ALL_KINDS) {
      // A read or a write alone is kept as it stands.
      if (kind === "readLastIndex" || kind === "writeLastIndex") continue;
      const visible = ["a", "b", "a*", "ab"].some((text) => INPUTS.some((input) => showsState(text, flags, [kind, kind], input)));
      expect([flags, kind, needsOf(flagsOf(flags), 0, [use(kind)]).state !== undefined]).toEqual([flags, kind, visible]);
    }
  }
  const both: readonly RegExpUse[] = [{ kind: "readLastIndex" }, { kind: "writeLastIndex" }];
  expect(both.map((one) => needsOf(NO_FLAGS, 0, [one]).state)).toEqual([undefined, undefined]);
  expect(needsOf(NO_FLAGS, 0, both).state?.kind).toBe("writeLastIndex");
});

test("matchAll and replaceAll need the flag g", () => {
  for (const kind of ALL_KINDS) {
    for (const flags of ["", "y", "g", "gy"]) {
      let throws = false;
      try {
        if (kind === "matchAll") "a".matchAll(new RegExp("a", flags));
        if (kind === "replaceAll") "a".replaceAll(new RegExp("a", flags), "");
      } catch {
        throws = true;
      }
      const issue = missingGlobal(flagsOf(flags), use(kind));
      expect([kind, flags, issue?.code]).toEqual([kind, flags, throws ? "MT2507" : undefined]);
    }
  }
});
