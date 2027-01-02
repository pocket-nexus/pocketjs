// Runs the plan of the direct form as the generated function will: a decided choice is never
// taken back, and only the decisions named `retry…`, `giveBack` and `takeMore` loop around the
// rest. Where a decision is wrong, the result differs from the guest's.

import { unreachable } from "../../../microts/compiler/support/assert.ts";
import {
  type ChoiceMatcher, type Decision, type DirectPlan, type FlatItem, flatItems, optionalArms,
} from "../../../microts/compiler/regexp/direct.ts";
import type { Matcher, RepeatMatcher, ResolvedPattern } from "../../../microts/compiler/regexp/matcher.ts";
import { has, LINE_ENDS } from "../../../microts/compiler/regexp/sets.ts";
import type { GroupPositions } from "../../../microts/compiler/regexp/spec-matcher.ts";

const OUTSIDE = -1;
type Groups = (readonly [start: number, end: number] | undefined)[];
type Rest = (at: number) => number | undefined;

export class PlanMatcher {
  /** Characters read. */
  steps = 0;
  /** Times a retry loop went to another way. */
  retries = 0;
  private readonly pattern: ResolvedPattern;
  private readonly root: Matcher;
  private readonly plan: DirectPlan;
  private readonly anchored: boolean;
  private chars: readonly number[] = [];
  private groups: Groups = [];
  private opened: number[] = [];

  /** `root` is the matcher that the plan was made for. */
  constructor(pattern: ResolvedPattern, root: Matcher, plan: DirectPlan, anchored: boolean) {
    this.pattern = pattern;
    this.root = root;
    this.plan = plan;
    this.anchored = anchored;
  }

  match(text: string, from: number): readonly GroupPositions[] | undefined {
    const offsets: number[] = [];
    const chars: number[] = [];
    for (let at = 0; at < text.length; ) {
      const char = (this.pattern.points ? text.codePointAt(at) : text.charCodeAt(at)) ?? 0;
      offsets.push(at);
      chars.push(char);
      at += char > 0xffff ? 2 : 1;
    }
    offsets.push(text.length);
    this.chars = chars;
    const items = flatItems(this.root);
    for (let start = offsets.findLastIndex((offset) => offset <= from); start <= chars.length; start++) {
      if (this.anchored && start > 0) return undefined;
      this.groups = this.pattern.syntax.groups.map(() => undefined);
      const end = this.run(items, 0, start, (at) => at);
      if (end !== undefined) {
        const found: Groups = [[start, end], ...this.groups];
        return found.map((group) => group && [offsets[group[0]] ?? 0, offsets[group[1]] ?? 0]);
      }
    }
    return undefined;
  }

  private char(at: number): number {
    this.steps++;
    return this.chars[at] ?? OUTSIDE;
  }

  /** The items from `index` on, and then the rest. */
  private run(items: readonly FlatItem[], index: number, at: number, rest: Rest): number | undefined {
    for (let i = index; i < items.length; i++) {
      const item = items[i];
      if (item === undefined) break;
      if (item.kind === "groupStart") {
        this.opened[item.index] = at;
      } else if (item.kind === "groupEnd") {
        this.groups[item.index - 1] = [this.opened[item.index] ?? 0, at];
      } else {
        const ways = this.retryWays(item.node, at);
        if (ways !== undefined) {
          const opened = [...this.opened];
          for (const way of ways) {
            const groups = [...this.groups];
            const next = way();
            const end = next === undefined ? undefined : this.run(items, i + 1, next, rest);
            if (end !== undefined) return end;
            this.groups = groups;
            this.opened = [...opened];
            this.retries++;
          }
          return undefined;
        }
        const next = this.once(item.node, at);
        if (next === undefined) return undefined;
        at = next;
      }
    }
    return rest(at);
  }

  /** The first success of a part, without the rest. */
  private whole(node: Matcher, at: number): number | undefined {
    return this.run(flatItems(node), 0, at, (end) => end);
  }

  private retryWays(node: Matcher, at: number): Iterable<() => number | undefined> | undefined {
    const decision = this.plan.decisions.get(node);
    switch (decision?.kind) {
      case "retryArms":
        return node.kind === "choice" ? node.arms.map((arm) => () => this.whole(arm, at)) : undefined;
      case "retryOptional": {
        if (node.kind !== "repeat") return undefined;
        const arms = optionalArms(node).map((arm) => () => this.whole(arm, at));
        const none = (): number => at;
        return node.lazy ? [none, ...arms] : [...arms, none];
      }
      case "giveBack":
        return node.kind === "repeat" ? this.giveBack(node, decision.width, at) : undefined;
      case "takeMore":
        return node.kind === "repeat" ? this.takeMore(node, at) : undefined;
      default:
        return undefined;
    }
  }

  private *giveBack(node: RepeatMatcher, width: number, at: number): Iterable<() => number | undefined> {
    let count = 0;
    let end = at;
    for (; count < node.max; count++) {
      const next = this.whole(node.body, end);
      if (next === undefined) break;
      end = next;
    }
    for (; count >= node.min; count--, end -= width) {
      const way = end;
      yield () => way;
    }
  }

  private *takeMore(node: RepeatMatcher, at: number): Iterable<() => number | undefined> {
    let end = at;
    for (let count = 0; count <= node.max; count++) {
      const way = end;
      if (count >= node.min) yield () => way;
      const next = count === node.max ? undefined : this.whole(node.body, end);
      if (next === undefined) return;
      end = next;
    }
  }

  /** A part with one way to succeed. */
  private once(node: Matcher, at: number): number | undefined {
    switch (node.kind) {
      case "set":
        return has(node.set, this.char(at)) ? at + 1 : undefined;
      case "choice":
        return this.choice(node, at);
      case "repeat":
        return this.repeat(node, this.decision(node), at);
      case "look": {
        const groups = [...this.groups];
        const found = this.whole(node.body, at) !== undefined;
        if (found === node.negated) return undefined;
        if (node.negated) this.groups = groups;
        return at;
      }
      case "textStart":
        return at === 0 ? at : undefined;
      case "lineStart":
        return at === 0 || has(LINE_ENDS, this.char(at - 1)) ? at : undefined;
      case "textEnd":
        return at === this.chars.length ? at : undefined;
      case "lineEnd":
        return at === this.chars.length || has(LINE_ENDS, this.char(at)) ? at : undefined;
      case "wordBoundary":
        return (has(node.word, this.char(at - 1)) !== has(node.word, this.char(at))) !== node.negated ? at : undefined;
      case "sequence":
      case "group":
      case "reference":
      case "hole":
        throw new Error(`the direct form has no ${node.kind} here`);
      default:
        return unreachable(node, "matcher");
    }
  }

  private decision(node: Matcher): Decision {
    const decision = this.plan.decisions.get(node);
    if (decision === undefined) throw new Error(`no decision for a ${node.kind}`);
    return decision;
  }

  private choice(node: ChoiceMatcher, at: number): number | undefined {
    const decision = this.decision(node);
    if (decision.kind === "armByNext") {
      const char = this.char(at);
      const arm = node.arms[decision.starts.findIndex((start) => (char === OUTSIDE ? start.bound : has(start.set, char)))];
      return arm === undefined ? undefined : this.whole(arm, at);
    }
    for (const arm of node.arms) {
      const groups = [...this.groups];
      const end = this.whole(arm, at);
      if (end !== undefined) return end;
      this.groups = groups;
    }
    return undefined;
  }

  private repeat(node: RepeatMatcher, decision: Decision, at: number): number | undefined {
    switch (decision.kind) {
      case "exact":
        return this.iterations(node, node.min, at);
      case "least":
        return this.iterations(node, node.min, at);
      case "whileNext": {
        let count = 0;
        for (; count < node.max && has(decision.start, this.char(at)); count++) {
          const next = this.iteration(node, at);
          if (next === undefined) return undefined;
          at = next;
        }
        return count < node.min ? undefined : at;
      }
      case "untilFailure": {
        let count = 0;
        for (; count < node.max; count++) {
          const groups = [...this.groups];
          const next = this.iteration(node, at);
          if (next === undefined) {
            this.groups = groups;
            break;
          }
          at = next;
        }
        return count < node.min ? undefined : at;
      }
      default:
        throw new Error(`${decision.kind} is no decision of a repetition without a retry`);
    }
  }

  private iterations(node: RepeatMatcher, count: number, at: number): number | undefined {
    let end: number | undefined = at;
    for (let i = 0; i < count && end !== undefined; i++) end = this.iteration(node, end);
    return end;
  }

  /** The groups of a repeated part start every iteration unset. */
  private iteration(node: RepeatMatcher, at: number): number | undefined {
    for (let index = node.groups.before + 1; index <= node.groups.after; index++) this.groups[index - 1] = undefined;
    return this.whole(node.body, at);
  }
}
