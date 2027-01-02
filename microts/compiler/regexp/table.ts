// Matcher -> table of the shared machine, and the parts of the machine that the table uses.
//
// A pattern that has a direct plan keeps the decisions of the plan: where the generated function
// would not come back to a choice, the table drops it with a bar. So a table asks the machine
// for the work of the direct form, and its stack does not grow with the text.

import { unreachable } from "../support/assert.ts";
import { cannotFail, type ChoiceMatcher, type DirectPlan } from "./direct.ts";
import { ANY_EDGE, areApart, type Edge, firstEdge, joinEdges, startSet } from "./edges.ts";
import { isAnchored } from "./facts.ts";
import { canBeEmpty, groupsIn, type Matcher, type RepeatMatcher } from "./matcher.ts";
import { type CharSet, isSubset, onlyMember, WORD_CHARS, equalSets } from "./sets.ts";
import {
  BACKWARD, encodeSet, HeaderFlag, LoopMode, MAX_HOLES, MAX_REGISTERS, MAX_TABLE_BYTES, NO_BOUND, Op, RunMode, word,
} from "./table-format.ts";

/**
 * The parts of the machine beside sequences, choices and runs that are kept whole. A program
 * has one machine, with the union of the features of its tables.
 */
export const FEATURES = [
  /** Positions of groups. */
  "groups",
  /** Runs of one set that give characters back. */
  "giveBack",
  /** Lazy repetitions. */
  "lazy",
  /** Counters, and the test for empty iterations. */
  "counted",
  /** Lookahead and lookbehind. */
  "lookaround",
  /** References to groups and run-time text. */
  "references",
  /** The case table in flash: references and run-time text with the flag i. */
  "caseTables",
  /** Characters are code points in some pattern. */
  "points",
] as const;

export type Feature = (typeof FEATURES)[number];

export interface PatternTable {
  readonly kind: "table";
  readonly bytes: Uint8Array;
  /** In the order of `FEATURES`. */
  readonly features: readonly Feature[];
  /** The groups that have registers, in ascending order. References in the table name a group by its place here, from 1. */
  readonly groups: readonly number[];
  /** Two for the match, two for the start and the end of each of `groups`, then the counters. */
  readonly registers: number;
}

export type TableResult = PatternTable | { readonly kind: "tooLarge"; readonly limit: string };

/** `root` holds only the groups that the program reads. `plan` is its direct plan, when it has one. */
export function encodeTable(root: Matcher, points: boolean, plan?: DirectPlan): TableResult {
  const groups = groupsIn(root).toSorted((a, b) => a - b);
  const encoder = new Encoder(root, groups, points, plan);
  const bytes = encoder.encode();
  if (bytes.length > MAX_TABLE_BYTES) return { kind: "tooLarge", limit: `${MAX_TABLE_BYTES} bytes` };
  if (encoder.registers > MAX_REGISTERS) return { kind: "tooLarge", limit: `${MAX_REGISTERS} positions of groups that are read and counters` };
  if (encoder.holes > MAX_HOLES) return { kind: "tooLarge", limit: `${MAX_HOLES} run-time texts` };
  const features = FEATURES.filter((feature) => encoder.features.has(feature));
  return { kind: "table", bytes: Uint8Array.from(bytes), features, groups, registers: encoder.registers };
}

/** What follows a part; unknown inside a lookbehind, which runs towards the start. */
interface Place {
  readonly after: Edge;
  readonly sure: boolean;
  readonly backward: boolean;
}

class Encoder {
  readonly features = new Set<Feature>();
  registers: number;
  holes = 0;
  private readonly root: Matcher;
  private readonly points: boolean;
  private readonly plan: DirectPlan | undefined;
  /** The place of each group among the registers, from 1. */
  private readonly slots: ReadonlyMap<number, number>;
  private readonly bytes: number[] = [];

  constructor(root: Matcher, groups: readonly number[], points: boolean, plan: DirectPlan | undefined) {
    this.root = root;
    this.points = points;
    this.plan = plan;
    this.slots = new Map(groups.map((index, i) => [index, i + 1]));
    this.registers = 2 * (groups.length + 1);
    if (points) this.features.add("points");
  }

  encode(): readonly number[] {
    const start = startSet(this.root);
    const flags = (isAnchored(this.root) ? HeaderFlag.anchored : 0) | (this.points ? HeaderFlag.points : 0) | (start !== undefined ? HeaderFlag.start : 0);
    this.emit(flags, 0, ...(start !== undefined ? encodeSet(start, this.points) : []));
    this.node(this.root, { after: ANY_EDGE, sure: true, backward: false });
    this.emit(Op.match);
    this.bytes[1] = Math.min(this.registers, MAX_REGISTERS);
    return this.bytes;
  }

  private emit(...bytes: readonly number[]): void {
    for (const byte of bytes) this.bytes.push(byte);
  }

  /** Room for a position in the table. */
  private hole(): number {
    this.emit(0, 0);
    return this.bytes.length - 2;
  }

  private fill(hole: number, to = this.bytes.length): void {
    [this.bytes[hole], this.bytes[hole + 1]] = word(to);
  }

  private node(node: Matcher, place: Place): void {
    const direction = place.backward ? BACKWARD : 0;
    switch (node.kind) {
      case "set":
        return this.set(node.set, direction);
      case "sequence":
        return this.sequence(node.items, place);
      case "choice":
        return this.choice(node, place);
      case "group": {
        this.features.add("groups");
        const start = 2 * this.slot(node.index);
        const [first, second] = place.backward ? [start + 1, start] : [start, start + 1];
        this.emit(Op.save, first);
        this.node(node.body, place);
        this.emit(Op.save, second);
        return;
      }
      case "repeat":
        return node.body.kind === "set" ? this.run(node, node.body.set, place) : this.repeat(node, place);
      case "look": {
        this.features.add("lookaround");
        this.emit(node.negated ? Op.lookNot : Op.look);
        const to = this.hole();
        this.node(node.body, { after: ANY_EDGE, sure: !node.behind, backward: node.behind });
        this.emit(Op.lookEnd);
        this.fill(to);
        return;
      }
      case "textStart":
      case "lineStart":
      case "textEnd":
      case "lineEnd":
        return this.emit(Op[node.kind]);
      case "wordBoundary":
        return this.emit(node.negated ? Op.noWordBoundary : Op.wordBoundary, equalSets(node.word, WORD_CHARS) ? 0 : 1);
      case "reference":
      case "hole": {
        this.features.add("references");
        if (node.fold !== undefined) this.features.add("caseTables");
        const folded = node.fold !== undefined ? 1 : 0;
        if (node.kind === "reference") this.emit(Op.reference | direction, folded, node.groups.length, ...node.groups.map((index) => this.slot(index)));
        else {
          this.holes = Math.max(this.holes, node.hole + 1);
          this.emit(Op.hole | direction, folded, node.hole);
        }
        return;
      }
      default:
        return unreachable(node, "matcher");
    }
  }

  /** The groups of a reference are all in the matcher. */
  private slot(group: number): number {
    const slot = this.slots.get(group);
    if (slot === undefined) throw new Error(`group ${group} has no registers`);
    return slot;
  }

  private choice(node: ChoiceMatcher, place: Place): void {
    const decision = this.plan?.decisions.get(node);
    const final = decision?.kind === "armByNext" || decision?.kind === "firstArm";
    const arms = decision?.kind === "armByNext" ? decidingFirst(node.arms, decision.starts) : node.arms;
    const ends: number[] = [];
    arms.forEach((arm, i) => {
      if (i === arms.length - 1) return this.node(arm, place);
      this.emit(final ? Op.bar : Op.split);
      const other = this.hole();
      this.node(arm, place);
      this.emit(final ? Op.commit : Op.jump);
      ends.push(this.hole());
      this.fill(other);
    });
    for (const end of ends) this.fill(end);
  }

  private set(set: CharSet, direction: number): void {
    const only = onlyMember(set);
    if (only !== undefined && only < 0x80) this.emit(Op.char | direction, only);
    else this.emit(Op.set | direction, ...encodeSet(set, this.points));
  }

  private sequence(items: readonly Matcher[], place: Place): void {
    if (place.backward) {
      for (const item of items.toReversed()) this.node(item, place);
      return;
    }
    let { after, sure } = place;
    const places = items.toReversed().map((item): readonly [Matcher, Place] => {
      const own: Place = { after, sure, backward: false };
      after = firstEdge(item, after);
      sure &&= cannotFail(item);
      return [item, own];
    });
    for (const [item, own] of places.reverse()) this.node(item, own);
  }

  private run(node: RepeatMatcher, set: CharSet, place: Place): void {
    const { min, max } = node;
    const mode = this.runMode(node, set, place);
    if (mode === "least" && min === 0) return;
    if (mode === "lazy") this.features.add("lazy");
    if (mode === "giveBack") this.features.add("giveBack");
    const most = mode === "least" ? min : max;
    this.emit(Op.run | (place.backward ? BACKWARD : 0), RunMode[mode === "least" ? "keep" : mode], ...word(min), ...count(most), ...encodeSet(set, this.points));
  }

  private runMode(node: RepeatMatcher, set: CharSet, place: Place): "least" | "keep" | "lazy" | "giveBack" {
    const decision = this.plan?.decisions.get(node);
    switch (decision?.kind) {
      case "least":
        return "least";
      case "takeMore":
        return "lazy";
      case "giveBack":
        return "giveBack";
      case "exact":
      case "whileNext":
      case "untilFailure":
        return "keep";
      default: {
        if (node.min === node.max || (!place.backward && areApart({ set, bound: false }, place.after))) return "keep";
        if (place.sure) return node.lazy ? "least" : "keep";
        return node.lazy ? "lazy" : "giveBack";
      }
    }
  }

  private repeat(node: RepeatMatcher, place: Place): void {
    const again = node.max > 1 ? joinEdges(firstEdge(node.body, place.after), place.after) : place.after;
    const inner: Place = { after: again, sure: false, backward: place.backward };
    const decision = this.plan?.decisions.get(node);
    switch (decision?.kind) {
      case "least":
      case "exact":
        return this.iterations(node, inner);
      case "whileNext":
      case "untilFailure":
        return this.finalLoop(node, inner);
      case "giveBack": {
        // One choice for the whole loop. Without room for the width each iteration is a choice.
        if (node.max === 1 || decision.width > MAX_WIDTH) return this.openLoop(node, inner, true);
        const counter = this.finalCountedLoop(node, inner);
        this.features.add("giveBack");
        return this.emit(Op.giveBack, counter, ...word(node.min), ...word(decision.width));
      }
      case "takeMore":
        return this.openLoop(node, inner, true);
      default:
        return this.openLoop(node, inner, false);
    }
  }

  /** The least count of iterations, each with one way to succeed. */
  private iterations(node: RepeatMatcher, inner: Place): void {
    const { body, min } = node;
    if (min === 0) return;
    if (min === 1) return this.node(body, inner);
    const counter = this.register();
    this.emit(Op.zero, counter);
    const head = this.bytes.length;
    this.emit(Op.loop, counter, LoopMode.greedy, ...word(min), ...word(min));
    const exit = this.hole();
    this.emit(Op.enter, counter);
    this.clear(body);
    this.part(body, inner, true);
    this.emit(Op.jump, ...word(head));
    this.fill(exit);
  }

  /** Iterations until one fails, without a choice that stays. */
  private finalLoop(node: RepeatMatcher, inner: Place): void {
    const { body, min, max } = node;
    if (min > 1 || (max !== Infinity && max !== 1)) {
      this.finalCountedLoop(node, inner);
      return;
    }
    this.emit(Op.bar);
    const exit = this.hole();
    const head = this.bytes.length;
    if (max !== 1) this.clear(body);
    this.node(body, inner);
    this.emit(max === 1 ? Op.commit : Op.again);
    const next = this.hole();
    this.fill(next, max === 1 ? this.bytes.length : head);
    // A first iteration that fails fails the loop when it needs one.
    if (min === 0) this.fill(exit);
  }

  /** Returns the register that holds the count of iterations afterwards. */
  private finalCountedLoop(node: RepeatMatcher, inner: Place): number {
    const counter = this.register();
    this.emit(Op.zero, counter);
    const head = this.bytes.length;
    this.emit(Op.loop, counter, LoopMode.final, ...word(node.min), ...count(node.max));
    const exit = this.hole();
    this.emit(Op.enter, counter);
    this.clear(node.body);
    this.node(node.body, inner);
    this.emit(Op.commit, ...word(head));
    this.fill(exit);
    return counter;
  }

  /** Each iteration leaves a choice. `final`: the iteration itself leaves none. */
  private openLoop(node: RepeatMatcher, inner: Place, final: boolean): void {
    const { body, min, max, lazy } = node;
    const empty = canBeEmpty(body);
    if (lazy) this.features.add("lazy");
    const split = lazy ? Op.splitLazy : Op.split;
    if (min === 1 && max === Infinity && !empty) {
      // body, then a choice between going on and the body again
      const head = this.bytes.length;
      this.clear(body);
      this.part(body, inner, final);
      this.emit(split);
      const exit = this.hole();
      this.emit(Op.jump, ...word(head));
      return this.fill(exit);
    }
    const mark = empty ? this.register() : 0;
    if (min === 0 && (max === 1 || max === Infinity)) {
      const head = this.bytes.length;
      this.emit(split);
      const exit = this.hole();
      this.clear(body);
      if (empty) this.emit(Op.save, mark);
      this.part(body, inner, final);
      if (empty) this.emit(Op.moved, mark);
      if (max !== 1) this.emit(Op.jump, ...word(head));
      return this.fill(exit);
    }
    const counter = this.register();
    this.emit(Op.zero, counter);
    const head = this.bytes.length;
    this.emit(Op.loop, counter, lazy ? LoopMode.lazy : LoopMode.greedy, ...word(min), ...count(max));
    const exit = this.hole();
    this.emit(Op.enter, counter);
    this.clear(body);
    if (empty) this.emit(Op.save, mark);
    this.part(body, inner, final);
    if (empty) this.emit(Op.notEmpty, mark, counter, ...word(min));
    this.emit(Op.jump, ...word(head));
    this.fill(exit);
  }

  /** `final`: the choices of the part are dropped at its end. */
  private part(node: Matcher, place: Place, final: boolean): void {
    if (!final || !this.leavesChoice(node)) return this.node(node, place);
    this.emit(Op.bar, 0, 0);
    this.node(node, place);
    this.emit(Op.commit);
    const next = this.hole();
    this.fill(next);
  }

  /** Whether choices of a part with a plan can be on the stack after its success. */
  private leavesChoice(node: Matcher): boolean {
    const decision = this.plan?.decisions.get(node)?.kind;
    switch (node.kind) {
      case "sequence":
        return node.items.some((item) => this.leavesChoice(item));
      case "choice":
        // All but the last in the table end with `commit`.
        return (decision !== "armByNext" && decision !== "firstArm") || node.arms.some((arm) => this.leavesChoice(arm));
      case "group":
        return this.leavesChoice(node.body);
      case "repeat":
        if (decision === "least") return node.min === 1 && this.leavesChoice(node.body);
        return decision !== "exact" && decision !== "whileNext" && decision !== "untilFailure";
      default:
        return false;
    }
  }

  private register(): number {
    this.features.add("counted");
    return this.registers++;
  }

  /** Unsets the groups of the body that are kept. Their registers follow each other. */
  private clear(body: Matcher): void {
    const slots = groupsIn(body).map((index) => this.slot(index));
    if (slots.length > 0) this.emit(Op.clear, 2 * Math.min(...slots), 2 * Math.max(...slots) + 1);
  }
}

/**
 * The next character decides between these arms, so at most one leads to a match and their order
 * is free. The table takes the first that succeeds. An arm that can succeed before a character
 * that only the other arms allow comes last: it read nothing, and what follows it will fail.
 */
function decidingFirst(arms: readonly Matcher[], starts: readonly Edge[]): readonly Matcher[] {
  const decides = arms.map((arm, i) => {
    const [free, start] = [firstEdge(arm, ANY_EDGE), starts[i] ?? ANY_EDGE];
    return isSubset(free.set, start.set) && (start.bound || !free.bound);
  });
  return [...arms.filter((_, i) => decides[i] === true), ...arms.filter((_, i) => decides[i] !== true)];
}

/** The largest step of `giveBack`. */
const MAX_WIDTH = 0xffff;

function count(value: number): readonly [number, number] {
  return word(value === Infinity ? NO_BOUND : value);
}
