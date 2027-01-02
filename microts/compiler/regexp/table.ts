// Matcher -> table of the shared machine, and the parts of the machine that the table uses.

import { unreachable } from "../support/assert.ts";
import { cannotFail } from "./direct.ts";
import { ANY_EDGE, areApart, type Edge, firstEdge, joinEdges, startSet } from "./edges.ts";
import { isAnchored } from "./facts.ts";
import { canBeEmpty, groupsIn, type GroupSpan, type Matcher, type RepeatMatcher } from "./matcher.ts";
import { type CharSet, onlyMember, WORD_CHARS, equalSets } from "./sets.ts";
import {
  BACKWARD, encodeSet, HeaderFlag, MAX_REGISTERS, MAX_TABLE_BYTES, NO_BOUND, Op, RunMode, word,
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
  /** Without groups in the matcher two, otherwise 2i and 2i+1 for the start and the end of group i; counters follow. */
  readonly registers: number;
}

export type TableResult = PatternTable | { readonly kind: "tooLarge"; readonly limit: string };

/** `root` holds only the groups that the program reads; `groups` counts all of the pattern. */
export function encodeTable(root: Matcher, groups: number, points: boolean): TableResult {
  const encoder = new Encoder(root, groups, points);
  const bytes = encoder.encode();
  if (bytes.length > MAX_TABLE_BYTES) return { kind: "tooLarge", limit: `${MAX_TABLE_BYTES} bytes` };
  if (encoder.registers > MAX_REGISTERS) return { kind: "tooLarge", limit: `${MAX_REGISTERS} positions of groups and counters` };
  const features = FEATURES.filter((feature) => encoder.features.has(feature));
  return { kind: "table", bytes: Uint8Array.from(bytes), features, registers: encoder.registers };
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
  private readonly root: Matcher;
  private readonly points: boolean;
  private readonly bytes: number[] = [];

  constructor(root: Matcher, groups: number, points: boolean) {
    this.root = root;
    this.points = points;
    this.registers = groupsIn(root).length === 0 ? 2 : 2 * (groups + 1);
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
      case "choice": {
        const ends: number[] = [];
        node.arms.forEach((arm, i) => {
          if (i === node.arms.length - 1) return this.node(arm, place);
          this.emit(Op.split);
          const other = this.hole();
          this.node(arm, place);
          this.emit(Op.jump);
          ends.push(this.hole());
          this.fill(other);
        });
        for (const end of ends) this.fill(end);
        return;
      }
      case "group": {
        this.features.add("groups");
        const [first, second] = place.backward ? [1, 0] : [0, 1];
        this.emit(Op.save, 2 * node.index + first);
        this.node(node.body, place);
        this.emit(Op.save, 2 * node.index + second);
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
        if (node.kind === "reference") this.emit(Op.reference | direction, folded, node.groups.length, ...node.groups);
        else this.emit(Op.hole | direction, folded, node.hole);
        return;
      }
      default:
        return unreachable(node, "matcher");
    }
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
    const { min, max, lazy } = node;
    const apart = !place.backward && areApart({ set, bound: false }, place.after);
    const least = lazy && place.sure;
    const keep = min === max || apart || place.sure;
    const mode = keep ? RunMode.keep : lazy ? RunMode.lazy : RunMode.giveBack;
    if (mode === RunMode.lazy) this.features.add("lazy");
    if (mode === RunMode.giveBack) this.features.add("giveBack");
    if (least && !apart && min === 0) return;
    const most = least && !apart ? min : max;
    this.emit(Op.run | (place.backward ? BACKWARD : 0), mode, ...word(min), ...count(most), ...encodeSet(set, this.points));
  }

  private repeat(node: RepeatMatcher, place: Place): void {
    const { body, min, max, lazy } = node;
    const empty = canBeEmpty(body);
    const again = max > 1 ? joinEdges(firstEdge(body, place.after), place.after) : place.after;
    const inner: Place = { after: again, sure: false, backward: place.backward };
    if (lazy) this.features.add("lazy");
    const split = lazy ? Op.splitLazy : Op.split;
    if (min === 1 && max === Infinity && !empty) {
      // body, then a choice between going on and the body again
      const head = this.bytes.length;
      this.clear(node.groups, body);
      this.node(body, inner);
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
      this.clear(node.groups, body);
      if (empty) this.emit(Op.save, mark);
      this.node(body, inner);
      if (empty) this.emit(Op.moved, mark);
      if (max !== 1) this.emit(Op.jump, ...word(head));
      return this.fill(exit);
    }
    this.features.add("counted");
    const counter = this.register();
    this.emit(Op.zero, counter);
    const head = this.bytes.length;
    this.emit(Op.loop, counter, lazy ? 1 : 0, ...word(min), ...count(max));
    const exit = this.hole();
    this.emit(Op.enter, counter);
    this.clear(node.groups, body);
    if (empty) this.emit(Op.save, mark);
    this.node(body, inner);
    if (empty) this.emit(Op.notEmpty, mark, counter, ...word(min));
    this.emit(Op.jump, ...word(head));
    this.fill(exit);
  }

  private register(): number {
    this.features.add("counted");
    return this.registers++;
  }

  /** Unsets the groups of the body that are kept. */
  private clear(span: GroupSpan, body: Matcher): void {
    if (groupsIn(body).length > 0) this.emit(Op.clear, 2 * span.before + 2, 2 * span.after + 1);
  }
}

function count(value: number): readonly [number, number] {
  return word(value === Infinity ? NO_BOUND : value);
}
