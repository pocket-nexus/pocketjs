// The comparisons with the guest that the tests run on a fixed range of seeds. Larger volumes
// are run by hand with the same functions.

import { costOf, planDirect } from "../../../microts/compiler/regexp/direct.ts";
import { factsOf, type PatternFacts } from "../../../microts/compiler/regexp/facts.ts";
import { childrenOf } from "../../../microts/compiler/regexp/matcher.ts";
import { parseFlags } from "../../../microts/compiler/regexp/flags.ts";
import { constantText, parsePattern } from "../../../microts/compiler/regexp/parse.ts";
import { resolvePattern } from "../../../microts/compiler/regexp/resolve.ts";
import { type GroupPositions, SpecMatcher, type SpecResult } from "../../../microts/compiler/regexp/spec-matcher.ts";
import type { PatternSyntax } from "../../../microts/compiler/regexp/syntax.ts";
import { encodeTable } from "../../../microts/compiler/regexp/table.ts";
import { UnicodeTables } from "../../../microts/compiler/regexp/unicode.ts";
import { random } from "../support/random.ts";
import { damage, type Draw, drawFlags, drawSyntaxSoup, drawText, PatternGenerator, pick } from "./generate.ts";
import { guestAccepts } from "./guest.ts";
import { PlanMatcher } from "./plan-matcher.ts";
import { TableMachine } from "./table-machine.ts";

export const tables = new UnicodeTables();

export function show(text: string, flags: string): string {
  return `/${[...text].map((char) => (char < " " || char > "~" ? `{${char.codePointAt(0)?.toString(16)}}` : char)).join("")}/${flags}`;
}

export interface SyntaxCounts {
  readonly patterns: number;
  readonly accepted: number;
  readonly refused: number;
  /** Valid on the guest and refused by a rule with a code of its own. */
  readonly unsupported: number;
  readonly differences: readonly string[];
}

/** Compares construction on the guest with the parser: patterns as generated, with one to three edits, and soup. */
export function compareSyntax(seed: number, count: number): SyntaxCounts {
  const draw = random(seed);
  let accepted = 0;
  let refused = 0;
  let unsupported = 0;
  const differences: string[] = [];
  for (let round = 0; round < count; round++) {
    const [text, flags] = drawDamaged(draw);
    const guest = guestAccepts(text, flags);
    const parsed = parseFlags(flags);
    const issues = parsed.kind === "invalid" ? ["MT2501"] : issueCodes(text, parsed.flags);
    if (issues.length === 0) accepted++;
    else if (issues.includes("MT2501")) refused++;
    else unsupported++;
    const agrees = guest ? !issues.includes("MT2501") : issues.length > 0;
    if (!agrees) differences.push(`${show(text, flags)} guest ${guest ? "accepts" : "refuses"}, parser ${issues.join(" ") || "accepts"}`);
  }
  return { patterns: count, accepted, refused, unsupported, differences };
}

function issueCodes(text: string, flags: PatternSyntax["flags"]): string[] {
  const result = parsePattern(constantText(text), flags, tables);
  return result.kind === "pattern" ? [] : result.issues.map((issue) => issue.code);
}

function drawDamaged(draw: Draw): readonly [text: string, flags: string] {
  let flags = drawFlags(draw) + pick(draw, ["", "", "g", "y", "d"]);
  if (draw(50) === 0) flags += pick(draw, ["g", "i", "u", "v", "x", "I", "uv"]);
  if (draw(6) === 0) return [drawSyntaxSoup(draw), flags];
  let text = new PatternGenerator(draw, { flags, everything: true }).pattern();
  for (let edits = pick(draw, [0, 1, 1, 1, 2, 3]); edits > 0; edits--) text = damage(draw, text);
  return [text, flags];
}

export interface MatchCounts {
  readonly patterns: number;
  readonly cases: number;
  /** Searches above the step limit of the specification matcher: not compared. */
  readonly limited: number;
  /** Patterns, and searches in them, that also ran the plan of the direct form. */
  readonly direct: number;
  readonly directCases: number;
  /** Searches of the machine over the table without a plan that ended within its limit of retries. */
  readonly tableCases: number;
  /** The same over the table that keeps the decisions of the direct plan. */
  readonly plannedCases: number;
  readonly differences: readonly string[];
}

export function shown(groups: readonly GroupPositions[] | undefined): string {
  return groups === undefined ? "no match" : groups.map((group) => (group === undefined ? "-" : group.join(".."))).join(" ");
}

export function shownResult(result: SpecResult): string {
  return result.kind === "match" ? shown(result.groups) : result.kind === "noMatch" ? "no match" : "limit";
}

/** The guest's `exec` from `from` on. */
export function guestMatch(text: string, flags: string, input: string, from: number): string {
  const pattern = new RegExp(text, `${flags.replace(/[dgy]/g, "")}dg`);
  pattern.lastIndex = from;
  const match = pattern.exec(input);
  return shown(match === null ? undefined : (match.indices ?? []));
}

/** Whether the flag i makes two characters equal. */
export function caseEquality(points: boolean): (a: number, b: number) => boolean {
  const representative = new Map<number, number>();
  for (const members of tables.caseClasses(points ? "point" : "unit")) for (const char of members) representative.set(char, members[0] ?? char);
  return (a, b) => (representative.get(a) ?? a) === (representative.get(b) ?? b);
}

/** What a match contradicts of the facts of its pattern. */
function brokenFacts(facts: PatternFacts, groups: readonly GroupPositions[], input: string, from: number): string[] {
  const broken: string[] = [];
  const inPair = (at: number): boolean => at > 0 && isHigh(input.charCodeAt(at - 1)) && isLow(input.charCodeAt(at));
  const cuts = (group: GroupPositions): boolean => group !== undefined && (inPair(group[0]) || inPair(group[1]));
  const [whole] = groups;
  if (facts.anchored && whole?.[0] !== 0) broken.push("an anchored match does not start at 0");
  if (!facts.canBeEmpty && whole?.[0] === whole?.[1]) broken.push("the match is empty");
  for (const { index, always } of facts.groups) if (always && groups[index] === undefined) broken.push(`group ${index} is absent`);
  for (const { name, groups: sharing, always } of facts.names) {
    if (always && sharing.every((index) => groups[index] === undefined)) broken.push(`the name ${name} is absent`);
  }
  // A search that the program starts inside a pair can match there.
  if (inPair(from)) return broken;
  if (!facts.cutsPairs && cuts(whole)) broken.push("the match cuts a pair");
  for (const { index, cutsPairs } of facts.groups) if (!cutsPairs && cuts(groups[index])) broken.push(`group ${index} cuts a pair`);
  return broken;
}

function isHigh(unit: number): boolean {
  return unit >= 0xd800 && unit <= 0xdbff;
}

function isLow(unit: number): boolean {
  return unit >= 0xdc00 && unit <= 0xdfff;
}

/**
 * Compares the matches of the guest with those of the specification matcher over the syntax
 * tree, and with those of the direct form where the pattern has one. Also checks what the facts
 * and the cost of the pattern promise on each match.
 */
export function compareMatches(seed: number, count: number, texts: number): MatchCounts {
  const draw = random(seed);
  let patterns = 0;
  let cases = 0;
  let limited = 0;
  let direct = 0;
  let directCases = 0;
  let tableCases = 0;
  let plannedCases = 0;
  const differences: string[] = [];
  for (let round = 0; round < count; round++) {
    const flags = drawFlags(draw);
    let text = new PatternGenerator(draw, { flags, everything: draw(2) === 0 }).pattern();
    if (draw(3) === 0) text = damage(draw, text);
    const parsed = parseFlags(flags);
    if (parsed.kind === "invalid") throw new Error(parsed.message);
    const result = parsePattern(constantText(text), parsed.flags, tables);
    if (result.kind === "invalid") continue;
    patterns++;
    const resolved = resolvePattern(result.syntax, tables);
    const { root } = resolved;
    const spec = new SpecMatcher(result.syntax, tables);
    const facts = factsOf(resolved);
    const plan = planDirect(root);
    const cost = plan.kind === "plan" ? costOf(root, plan, !facts.anchored) : undefined;
    const planned = plan.kind === "plan" ? new PlanMatcher(resolved, root, plan, facts.anchored) : undefined;
    if (planned !== undefined) direct++;
    // Without the plan, and with the decisions of the plan that the program gets.
    const encoded = [encodeTable(root, resolved.points), ...(plan.kind === "plan" ? [encodeTable(root, resolved.points, plan)] : [])];
    const machines = encoded.map((table) => {
      if (table.kind === "tooLarge") throw new Error(`${show(text, flags)} has no table`);
      return { table, machine: new TableMachine(table.bytes, { equal: caseEquality(resolved.points), maxRetries: 100_000 }) };
    });
    for (let i = 0; i < texts; i++) {
      const input = drawText(draw, root, 14);
      const from = draw(3) === 0 ? draw(input.length + 1) : 0;
      const ours = spec.match(input, { from });
      cases++;
      if (ours.kind === "limit") {
        limited++;
        continue;
      }
      const guest = guestMatch(text, flags, input, from);
      const where = `${show(text, flags)} on ${show(input, "")} from ${from}`;
      if (guest !== shownResult(ours)) differences.push(`${where}: guest ${guest}, specification ${shownResult(ours)}`);
      if (ours.kind === "match") differences.push(...brokenFacts(facts, ours.groups, input, from).map((fact) => `${where}: ${fact}`));
      for (const [i, { table, machine }] of machines.entries()) {
        const byTable = machine.match(input, from, result.syntax.groups.length, table.groups);
        if (byTable === "limit") continue;
        if (i === 0) tableCases++;
        else plannedCases++;
        if (shown(byTable) !== guest) differences.push(`${where}: guest ${guest}, table ${i === 0 ? "without" : "with"} the plan ${shown(byTable)}`);
      }
      if (planned === undefined || cost === undefined) continue;
      planned.steps = 0;
      planned.retries = 0;
      const found = shown(planned.match(input, from));
      directCases++;
      if (found !== guest) differences.push(`${where}: guest ${guest}, direct ${found}`);
      // Without the counter, each retry loop runs once.
      const ways = cost.retries.reduce((total, node) => total + (node.kind === "choice" ? node.arms.length : Math.max(input.length + 1, childrenOf(node).flatMap(childrenOf).length + 2)), 0);
      if (!cost.counted && planned.retries > ways) differences.push(`${where}: ${planned.retries} retries are not counted`);
    }
  }
  return { patterns, cases, limited, direct, directCases, tableCases, plannedCases, differences };
}

export interface GrowthCounts {
  readonly patterns: number;
  readonly cases: number;
  readonly differences: readonly string[];
}

/**
 * Checks the degree that the cost of a direct plan promises: on a text of twice the length the
 * matcher reads at most 2 to that power as many characters, with room for the lower terms. The
 * table of the same plan keeps the degree, and its stack does not grow with the text.
 */
export function checkGrowth(seed: number, count: number): GrowthCounts {
  const draw = random(seed);
  let patterns = 0;
  let cases = 0;
  const differences: string[] = [];
  for (let round = 0; round < count; round++) {
    const flags = drawFlags(draw);
    const text = new PatternGenerator(draw, { flags, everything: false }).pattern();
    const parsed = parseFlags(flags);
    const result = parsed.kind === "flags" ? parsePattern(constantText(text), parsed.flags, tables) : undefined;
    if (result?.kind !== "pattern") continue;
    const resolved = resolvePattern(result.syntax, tables);
    const plan = planDirect(resolved.root);
    if (plan.kind === "blocked") continue;
    patterns++;
    const { anchored } = factsOf(resolved);
    const { degree } = costOf(resolved.root, plan, !anchored);
    const matcher = new PlanMatcher(resolved, resolved.root, plan, anchored);
    const table = encodeTable(resolved.root, resolved.points, plan);
    if (table.kind === "tooLarge") throw new Error(`${show(text, flags)} has no table`);
    const machine = new TableMachine(table.bytes, { equal: caseEquality(resolved.points), maxRetries: 10_000_000 });
    for (let i = 0; i < 4; i++) {
      const unit = drawText(draw, resolved.root, 5) || "a";
      const head = draw(2) === 0 ? drawText(draw, resolved.root, 5) : "";
      const end = pick(draw, ["", "!", "\n", "a"]);
      const textOf = (length: number): string => head + unit.repeat(Math.ceil(length / unit.length)).slice(0, length) + end;
      const stepsAt = (length: number): number => {
        matcher.steps = 0;
        matcher.match(textOf(length), 0);
        return matcher.steps;
      };
      const tableAt = (length: number): { readonly steps: number; readonly peak: number } => {
        if (machine.match(textOf(length), 0, result.syntax.groups.length, table.groups) === "limit") differences.push(`${show(text, flags)}: the table reaches the limit`);
        return { steps: machine.steps, peak: machine.peak };
      };
      const where = `${show(text, flags)} degree ${degree} on ${show(head, "")} ${show(unit, "")}* ${show(end, "")}`;
      const [once, twice] = [stepsAt(60), stepsAt(120)];
      const [shorter, longer] = [tableAt(60), tableAt(120)];
      cases++;
      if (twice > once * 2 ** degree * 1.25 + 400) differences.push(`${where}: ${once} steps, then ${twice}`);
      if (longer.steps > shorter.steps * 2 ** degree * 1.25 + 800) differences.push(`${where}: ${shorter.steps} steps of the table, then ${longer.steps}`);
      if (longer.peak > shorter.peak + STACK_NOISE) differences.push(`${where}: ${shorter.peak} entries on the stack, then ${longer.peak}`);
    }
  }
  return { patterns, cases, differences };
}

/** How many entries two texts of one shape can differ by where the stack does not grow. */
const STACK_NOISE = 6;

export interface HoleCounts {
  readonly patterns: number;
  readonly cases: number;
  readonly differences: readonly string[];
}

/**
 * Patterns with run-time text in them: the guest builds each from the escaped text, the
 * specification matcher and the machine compare with the text itself.
 */
export function compareHoles(seed: number, count: number, texts: number): HoleCounts {
  const draw = random(seed);
  let patterns = 0;
  let cases = 0;
  const differences: string[] = [];
  for (let round = 0; round < count; round++) {
    const flags = drawFlags(draw);
    const parsed = parseFlags(flags);
    if (parsed.kind === "invalid") throw new Error(parsed.message);
    const text = new PatternGenerator(draw, { flags, everything: false }).pattern();
    const holes = Array.from({ length: 1 + draw(2) }, () => draw(text.length + 1)).sort((a, b) => a - b).map((at) => ({ at }));
    const result = parsePattern({ text, holes }, parsed.flags, tables);
    if (result.kind === "invalid") continue;
    patterns++;
    const resolved = resolvePattern(result.syntax, tables);
    const spec = new SpecMatcher(result.syntax, tables);
    const table = encodeTable(resolved.root, resolved.points);
    if (table.kind === "tooLarge") throw new Error(`${show(text, flags)} has no table`);
    for (let i = 0; i < texts; i++) {
      const values = holes.map(() => pick(draw, HOLE_TEXTS));
      let source = "";
      holes.forEach(({ at }, index) => (source += text.slice(holes[index - 1]?.at ?? 0, at) + guestEscape(values[index] ?? "")));
      source += text.slice(holes[holes.length - 1]?.at ?? 0);
      const sample = drawText(draw, resolved.root, 8);
      const at = draw(sample.length + 1);
      const input = (sample.slice(0, at) + pick(draw, [...values, values.join(""), (values[0] ?? "").toUpperCase(), ""]) + sample.slice(at)).toWellFormed();
      const from = draw(3) === 0 ? draw(input.length + 1) : 0;
      const ours = spec.match(input, { from, holes: values });
      if (ours.kind === "limit") continue;
      cases++;
      const guest = guestMatch(source, flags, input, from);
      const where = `${show(source, flags)} on ${show(input, "")} from ${from}`;
      if (guest !== shownResult(ours)) differences.push(`${where}: guest ${guest}, specification ${shownResult(ours)}`);
      const byTable = new TableMachine(table.bytes, { equal: caseEquality(resolved.points), maxRetries: 100_000, holes: values }).match(input, from, result.syntax.groups.length, table.groups);
      if (byTable !== "limit" && shown(byTable) !== guest) differences.push(`${where}: guest ${guest}, table ${shown(byTable)}`);
    }
  }
  return { patterns, cases, differences };
}

const HOLE_TEXTS = ["", "a", "ab", "b", "1", "a.b", "*", "k", "\u212a", "😀", "é", "a-c", "\\", "(", "\n", " ", "ß", "x/y"];

/** `RegExp.escape` of the guest, which the library types do not declare. */
function guestEscape(text: string): string {
  const escape: unknown = Reflect.get(RegExp, "escape");
  if (typeof escape !== "function") throw new Error("the guest has no RegExp.escape");
  const escaped: unknown = Reflect.apply(escape, RegExp, [text]);
  if (typeof escaped !== "string") throw new Error("RegExp.escape returned no text");
  return escaped;
}
