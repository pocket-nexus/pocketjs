// The plan of the direct form: how a generated function without a stack takes each choice of
// a pattern, or the part that makes such a function impossible.
//
// A choice in a pattern is a `|` or a repetition. The function can take it when
//   - the next character decides it: the sets that can start the ways to go on are disjoint;
//   - what follows cannot fail: the first way that succeeds is the answer;
//   - the rest of the pattern stands inside a loop over the ways (`retry`): the arms of a
//     choice, an optional part, or the positions of a repetition whose iterations all have one
//     width, so that the loop steps back or forward without remembering positions.
// A retry loop contains the rest of its sequence, groups around it included. So it is possible
// in the outermost sequence and in a part whose first success is final; not in a part after
// which a failure can come back for another way.

import { unreachable } from "../support/assert.ts";
import { ANY_EDGE, areApart, type Edge, firstEdge, joinEdges } from "./edges.ts";
import { canBeEmpty, groupsIn, itemsOf, type Matcher, type RepeatMatcher } from "./matcher.ts";
import type { CharSet } from "./sets.ts";

export type ChoiceMatcher = Matcher & { readonly kind: "choice" };

export type Decision =
  /** Of a choice: the arm whose entry in `starts` holds the next character or the end of the text. */
  | { readonly kind: "armByNext"; readonly starts: readonly Edge[] }
  /** Of a choice: the first arm that succeeds; none is tried again. */
  | { readonly kind: "firstArm" }
  /** Of a choice: a loop over the arms around the rest. */
  | { readonly kind: "retryArms" }
  /** `{n}`: n iterations. */
  | { readonly kind: "exact" }
  /** Another iteration while the next character is in `start` and the bound allows it. */
  | { readonly kind: "whileNext"; readonly start: CharSet }
  /** Iterations until one fails, which is undone. */
  | { readonly kind: "untilFailure" }
  /** A lazy repetition whose rest cannot fail: the least count. */
  | { readonly kind: "least" }
  /** As many iterations as succeed, then a loop around the rest that gives back `width` characters at a time. */
  | { readonly kind: "giveBack"; readonly width: number }
  /** A loop around the rest that takes one more iteration of `width` characters at a time. */
  | { readonly kind: "takeMore"; readonly width: number }
  /** `x?`: a loop around the rest over the arms of `x` and the empty arm, which comes first when lazy. */
  | { readonly kind: "retryOptional" };

export type BlockReason =
  | "reference"
  | "hole"
  | "lookbehind"
  /** A repeated part that can be empty: whether an iteration counts depends on its width. */
  | "emptyIteration"
  /** Two arms can start with the same character, and a failure after them can come back. */
  | "choice"
  /** A repetition and what follows it can start with the same character, and its iterations differ in width. */
  | "width"
  /** The same, where the iterations have one width and a group records each. */
  | "recordedIteration"
  /** The same, inside a part that can be entered again. */
  | "nested";

/** The part of the pattern that no function without a stack can match. */
export interface Blocker {
  readonly node: Matcher;
  readonly reason: BlockReason;
}

export interface DirectPlan {
  readonly kind: "plan";
  /** One entry per choice and repetition that is executed. */
  readonly decisions: ReadonlyMap<Matcher, Decision>;
}

export type DirectResult = DirectPlan | { readonly kind: "blocked"; readonly blocker: Blocker };

/** `root` holds only the groups that the program reads. */
export function planDirect(root: Matcher): DirectResult {
  const planner = new Planner();
  try {
    planner.decide(root, { after: ANY_EDGE, sure: true, nest: true });
    return { kind: "plan", decisions: planner.decisions };
  } catch (error) {
    if (error instanceof Blocked) return { kind: "blocked", blocker: error.blocker };
    throw error;
  }
}

class Blocked extends Error {
  readonly blocker: Blocker;

  constructor(node: Matcher, reason: BlockReason) {
    super(reason);
    this.blocker = { node, reason };
  }
}

interface Place {
  /** What can stand after the part. */
  readonly after: Edge;
  /** What follows the part cannot fail. */
  readonly sure: boolean;
  /** What follows the part can stand inside a loop of it. */
  readonly nest: boolean;
}

/** A part whose every success is as good as the first: nothing comes back for another. */
const FINAL: Place = { after: ANY_EDGE, sure: true, nest: true };

class Planner {
  readonly decisions = new Map<Matcher, Decision>();

  decide(node: Matcher, place: Place): void {
    switch (node.kind) {
      case "sequence":
        return this.sequence(node.items, place);
      case "choice":
        return this.choice(node, place);
      case "group":
        return this.decide(node.body, place);
      case "repeat":
        return this.repeat(node, place);
      case "look":
        if (node.behind) throw new Blocked(node, "lookbehind");
        // A lookahead is left at its first success.
        return this.decide(node.body, FINAL);
      case "reference":
      case "hole":
        throw new Blocked(node, node.kind);
      case "set":
      case "textStart":
      case "lineStart":
      case "textEnd":
      case "lineEnd":
      case "wordBoundary":
        return;
      default:
        return unreachable(node, "matcher");
    }
  }

  private sequence(items: readonly Matcher[], place: Place): void {
    let { after, sure } = place;
    const places = items.toReversed().map((item): readonly [Matcher, Place] => {
      const own: Place = { after, sure, nest: place.nest };
      after = firstEdge(item, after);
      sure &&= cannotFail(item);
      return [item, own];
    });
    // In the order of the pattern, so that the blocker is the first one.
    for (const [item, own] of places.reverse()) this.decide(item, own);
  }

  private choice(node: ChoiceMatcher, place: Place): void {
    const starts = node.arms.map((arm) => firstEdge(arm, place.after));
    const byNext = starts.every((start, i) => starts.slice(0, i).every((other) => areApart(start, other)));
    if (byNext || place.sure) {
      // After the arm a failure comes back only when the rest can fail.
      for (const arm of node.arms) this.decide(arm, { ...place, nest: place.sure });
      this.decisions.set(node, byNext ? { kind: "armByNext", starts } : { kind: "firstArm" });
      return;
    }
    if (!place.nest) throw new Blocked(node, "choice");
    this.closedArms(node.arms, place.after);
    this.decisions.set(node, { kind: "retryArms" });
  }

  /** Arms inside a retry loop: each has one way to succeed. */
  private closedArms(arms: readonly Matcher[], after: Edge): void {
    for (const arm of arms) this.decide(arm, { after, sure: false, nest: false });
  }

  private repeat(node: RepeatMatcher, place: Place): void {
    const { body, min, max, lazy } = node;
    const empty = canBeEmpty(body);
    const start = firstEdge(body, place.after);
    const width = empty ? undefined : widthOf(body);
    const records = groupsIn(body).length > 0;
    // Every way through an iteration ends at the same place and leaves nothing behind.
    const uniform = width !== undefined && !records;
    const closed: Place = uniform ? FINAL : { after: max > 1 ? joinEdges(start, place.after) : place.after, sure: false, nest: false };

    if (min === max) return this.accept(node, { kind: "exact" }, closed);
    if (!empty && areApart(start, place.after)) return this.accept(node, { kind: "whileNext", start: start.set }, closed);
    if (place.sure && lazy) {
      // The iteration that reaches the least count is followed by a rest that cannot fail.
      if (min === 0) this.decisions.set(node, { kind: "least" });
      else this.accept(node, { kind: "least" }, min === 1 ? FINAL : closed);
      return;
    }
    if (empty) throw new Blocked(node, "emptyIteration");
    if (place.sure) return this.accept(node, { kind: "untilFailure" }, min <= 1 ? FINAL : closed);
    if (!place.nest) throw new Blocked(node, "nested");
    if (uniform) return this.accept(node, { kind: lazy ? "takeMore" : "giveBack", width }, closed);
    if (min === 0 && max === 1) {
      this.closedArms(optionalArms(node), place.after);
      this.decisions.set(node, { kind: "retryOptional" });
      return;
    }
    throw new Blocked(node, width !== undefined ? "recordedIteration" : "width");
  }

  private accept(node: RepeatMatcher, decision: Decision, body: Place): void {
    this.decide(node.body, body);
    this.decisions.set(node, decision);
  }
}

/** The arms of `x?` besides the empty one. */
export function optionalArms(node: RepeatMatcher): readonly Matcher[] {
  return node.body.kind === "choice" ? node.body.arms : [node.body];
}

/** Whether the part succeeds wherever it starts, given a rest that succeeds. A lower bound. */
export function cannotFail(node: Matcher): boolean {
  switch (node.kind) {
    case "sequence":
      return node.items.every(cannotFail);
    case "choice":
      return node.arms.some(cannotFail);
    case "group":
      return cannotFail(node.body);
    case "repeat":
      return node.min === 0;
    default:
      return false;
  }
}

/** One item of a sequence, or the start or the end of a group whose body stands between them. */
export type FlatItem =
  | { readonly kind: "item"; readonly node: Matcher }
  | { readonly kind: "groupStart"; readonly index: number }
  | { readonly kind: "groupEnd"; readonly index: number };

/** The items of a part with its groups opened: a retry loop of an item contains all that follow. */
export function flatItems(node: Matcher): readonly FlatItem[] {
  return itemsOf(node).flatMap((item): readonly FlatItem[] => {
    if (item.kind !== "group") return [{ kind: "item", node: item }];
    const { index, body } = item;
    return [{ kind: "groupStart", index }, ...flatItems(body), { kind: "groupEnd", index }];
  });
}

/** The number of characters of every match of the part, or undefined when matches differ. */
export function widthOf(node: Matcher): number | undefined {
  switch (node.kind) {
    case "set":
      return 1;
    case "sequence":
      return node.items.reduce<number | undefined>((total, item) => addWidths(total, widthOf(item)), 0);
    case "choice": {
      const [first, ...others] = node.arms.map(widthOf);
      return others.every((width) => width === first) ? first : undefined;
    }
    case "group":
      return widthOf(node.body);
    case "repeat": {
      const width = node.min === node.max ? widthOf(node.body) : undefined;
      return width === undefined ? undefined : width * node.min;
    }
    case "reference":
    case "hole":
      return undefined;
    default:
      return 0;
  }
}

function addWidths(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined || b === undefined ? undefined : a + b;
}

// ---- cost ---------------------------------------------------------------------------

export interface DirectCost {
  /** The choices that put the rest into a loop, in the order of the pattern. */
  readonly retries: readonly Matcher[];
  /**
   * The function counts retries against the limit of the target: a retry loop runs inside
   * another loop, be it of the search, of a repetition or of another retry.
   */
  readonly counted: boolean;
  /** An upper bound of the time: the steps grow as the text length to this power. */
  readonly degree: number;
}

export function costOf(root: Matcher, plan: DirectPlan, searches: boolean): DirectCost {
  const meter = new Meter(plan);
  const degree = meter.sequence(root, searches);
  const loops = searches ? 1 : 0;
  return { retries: meter.retries, counted: meter.nested, degree: degree + loops };
}

class Meter {
  readonly retries: Matcher[] = [];
  nested = false;
  private readonly plan: DirectPlan;

  constructor(plan: DirectPlan) {
    this.plan = plan;
  }

  /** The exponent of the steps from the start of the part on. `inLoop`: a loop runs them again. */
  sequence(node: Matcher, inLoop: boolean): number {
    let highest = 0;
    // The number of unbounded retry loops around the current item.
    let around = 0;
    let looped = inLoop;
    for (const flat of flatItems(node)) {
      if (flat.kind !== "item") continue;
      const item = flat.node;
      const decision = this.plan.decisions.get(item);
      const own = this.part(item, looped);
      highest = Math.max(highest, around + own);
      if (decision === undefined || !isRetry(decision)) continue;
      this.retries.push(item);
      if (looped) this.nested = true;
      looped = true;
      if (item.kind === "repeat" && item.max === Infinity) highest = Math.max(highest, ++around);
    }
    return highest;
  }

  private part(node: Matcher, inLoop: boolean): number {
    switch (node.kind) {
      case "choice":
        return Math.max(...node.arms.map((arm) => this.sequence(arm, inLoop)));
      case "look":
        return this.sequence(node.body, inLoop);
      case "repeat": {
        const decision = this.plan.decisions.get(node);
        if (decision?.kind === "least" && node.min === 0) return 0;
        const body = this.sequence(node.body, inLoop || node.max > 1);
        if (node.max !== Infinity) return body;
        // Iterations that only read what they consume share the length of the text.
        return this.rereads(node.body) ? body + 1 : Math.max(body, 1);
      }
      default:
        return 0;
    }
  }

  /** Whether the part can read characters that it does not consume. */
  private rereads(node: Matcher): boolean {
    switch (node.kind) {
      case "sequence":
        return node.items.some((item) => this.rereads(item));
      case "choice":
        return this.plan.decisions.get(node)?.kind !== "armByNext" || node.arms.some((arm) => this.rereads(arm));
      case "group":
        return this.rereads(node.body);
      case "repeat": {
        const decision = this.plan.decisions.get(node);
        if (decision === undefined || isRetry(decision)) return true;
        return (decision.kind === "untilFailure" && node.body.kind !== "set") || this.rereads(node.body);
      }
      case "look":
        return true;
      default:
        return false;
    }
  }
}

function isRetry(decision: Decision): boolean {
  switch (decision.kind) {
    case "retryArms":
    case "retryOptional":
    case "giveBack":
    case "takeMore":
      return true;
    case "armByNext":
    case "firstArm":
    case "exact":
    case "whileNext":
    case "untilFailure":
    case "least":
      return false;
    default:
      return unreachable(decision, "decision");
  }
}

