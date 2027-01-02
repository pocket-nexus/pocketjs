// Which characters can stand directly after and directly before a position of a pattern. Each
// answer is an upper bound: a character outside it cannot stand there when the match succeeds.

import { unreachable } from "../support/assert.ts";
import { canBeEmpty, type Matcher } from "./matcher.ts";
import { type CharSet, EMPTY_SET, intersect, isDisjoint, LINE_ENDS, MAX_POINT, union } from "./sets.ts";

/** The character beside a position; `bound` is the start or the end of the text. */
export interface Edge {
  readonly set: CharSet;
  readonly bound: boolean;
}

export const ANY_EDGE: Edge = { set: [0, MAX_POINT], bound: true };

export function joinEdges(...edges: readonly Edge[]): Edge {
  return { set: union(...edges.map((edge) => edge.set)), bound: edges.some((edge) => edge.bound) };
}

/** Whether the next character decides between the two. */
export function areApart(a: Edge, b: Edge): boolean {
  return !(a.bound && b.bound) && isDisjoint(a.set, b.set);
}

/** What can stand after the start of `node` when `after` can stand after its end. */
export function firstEdge(node: Matcher, after: Edge): Edge {
  switch (node.kind) {
    case "set":
      return { set: node.set, bound: false };
    case "sequence":
      return node.items.reduceRight((edge, item) => firstEdge(item, edge), after);
    case "choice":
      return joinEdges(...node.arms.map((arm) => firstEdge(arm, after)));
    case "group":
      return firstEdge(node.body, after);
    case "repeat": {
      const inner = firstEdge(node.body, after);
      return node.min === 0 || canBeEmpty(node.body) ? joinEdges(inner, after) : inner;
    }
    case "look":
      return node.negated || node.behind ? after : meet(firstEdge(node.body, ANY_EDGE), after);
    case "textEnd":
      return { set: EMPTY_SET, bound: after.bound };
    case "lineEnd":
      return { set: intersect(after.set, LINE_ENDS), bound: after.bound };
    case "textStart":
    case "lineStart":
    case "wordBoundary":
      return after;
    case "reference":
    case "hole":
      return ANY_EDGE;
    default:
      return unreachable(node, "matcher");
  }
}

/** What can stand before the end of `node` when `before` can stand before its start. */
export function lastEdge(node: Matcher, before: Edge): Edge {
  switch (node.kind) {
    case "set":
      return { set: node.set, bound: false };
    case "sequence":
      return node.items.reduce((edge, item) => lastEdge(item, edge), before);
    case "choice":
      return joinEdges(...node.arms.map((arm) => lastEdge(arm, before)));
    case "group":
      return lastEdge(node.body, before);
    case "repeat": {
      const inner = lastEdge(node.body, before);
      return node.min === 0 || canBeEmpty(node.body) ? joinEdges(inner, before) : inner;
    }
    case "look":
      return node.negated || !node.behind ? before : meet(lastEdge(node.body, ANY_EDGE), before);
    case "textStart":
      return { set: EMPTY_SET, bound: before.bound };
    case "lineStart":
      return { set: intersect(before.set, LINE_ENDS), bound: before.bound };
    case "textEnd":
    case "lineEnd":
    case "wordBoundary":
      return before;
    case "reference":
    case "hole":
      return ANY_EDGE;
    default:
      return unreachable(node, "matcher");
  }
}

function meet(a: Edge, b: Edge): Edge {
  return { set: intersect(a.set, b.set), bound: a.bound && b.bound };
}

/** Calls `visit` for the node and everything inside it with what can stand before and after it. */
export function visitWithEdges(node: Matcher, before: Edge, after: Edge, visit: (node: Matcher, before: Edge, after: Edge) => void): void {
  visit(node, before, after);
  switch (node.kind) {
    case "sequence": {
      const afterItem: Edge[] = [];
      let edge = after;
      for (let i = node.items.length - 1; i >= 0; i--) {
        afterItem[i] = edge;
        const item = node.items[i];
        if (item !== undefined) edge = firstEdge(item, edge);
      }
      let previous = before;
      node.items.forEach((item, i) => {
        visitWithEdges(item, previous, afterItem[i] ?? after, visit);
        previous = lastEdge(item, previous);
      });
      return;
    }
    case "choice":
      for (const arm of node.arms) visitWithEdges(arm, before, after, visit);
      return;
    case "group":
      visitWithEdges(node.body, before, after, visit);
      return;
    case "repeat": {
      // Between two iterations the body stands beside itself.
      const again = node.max > 1;
      const inBefore = again ? joinEdges(before, lastEdge(node.body, before)) : before;
      const inAfter = again ? joinEdges(after, firstEdge(node.body, after)) : after;
      visitWithEdges(node.body, inBefore, inAfter, visit);
      return;
    }
    case "look":
      if (node.behind) visitWithEdges(node.body, ANY_EDGE, after, visit);
      else visitWithEdges(node.body, before, ANY_EDGE, visit);
      return;
    default:
      return;
  }
}

/** The characters with which a match can start, or undefined when a match can be empty or start with anything. */
export function startSet(root: Matcher): CharSet | undefined {
  const edge = firstEdge(root, ANY_EDGE);
  return edge.bound || (edge.set[0] === 0 && (edge.set[1] ?? 0) >= 0xffff) ? undefined : edge.set;
}

