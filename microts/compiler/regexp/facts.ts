// What holds for every match of a pattern: the groups that always take part, and the places
// where a match can cut a pair of halves.

import { ANY_EDGE, type Edge, firstEdge, lastEdge, visitWithEdges } from "./edges.ts";
import { canBeEmpty, itemsOf, type Matcher, type ResolvedPattern, type SetMatcher, walk } from "./matcher.ts";
import { type CharSet, complement, HALVES, has, HIGH_HALVES, isDisjoint, isSubset, LOW_HALVES, MAX_UNIT } from "./sets.ts";

export interface GroupFact {
  readonly index: number;
  readonly name?: string;
  /** The group takes part in every match; otherwise a read of it can be absent. */
  readonly always: boolean;
  /** The text of the group can start or end between the two halves of a character. */
  readonly cutsPairs: boolean;
}

/** A property of `groups` of a match. Several groups share a name when at most one of them takes part. */
export interface NameFact {
  readonly name: string;
  readonly groups: readonly number[];
  readonly always: boolean;
}

export interface PatternFacts {
  /** The groups from 1 on. */
  readonly groups: readonly GroupFact[];
  /** In the order of the pattern; empty when `groups` of a match is absent. */
  readonly names: readonly NameFact[];
  /** An upper bound: whether the whole match can be empty. */
  readonly canBeEmpty: boolean;
  /** Every match starts at the start of the text. */
  readonly anchored: boolean;
  /** The match can start or end between the two halves of a character. */
  readonly cutsPairs: boolean;
}

export function factsOf(pattern: ResolvedPattern): PatternFacts {
  const { root, syntax } = pattern;
  const nameOf = new Map(syntax.groups.map((group) => [group.index, group.name]));
  const present = participants(root, nameOf);
  const cuts = pairCuts(pattern);
  const names = new Map<string, number[]>();
  for (const { index, name } of syntax.groups) {
    if (name === undefined) continue;
    const sharing = names.get(name);
    if (sharing === undefined) names.set(name, [index]);
    else sharing.push(index);
  }
  return {
    groups: syntax.groups.map(({ index, name }) => ({
      index,
      ...(name !== undefined ? { name } : {}),
      always: present.groups.has(index),
      cutsPairs: cuts.groups.has(index),
    })),
    names: [...names].map(([name, groups]) => ({ name, groups, always: present.names.has(name) })),
    canBeEmpty: canBeEmpty(root),
    anchored: isAnchored(root),
    cutsPairs: cuts.match,
  };
}

interface Participants {
  readonly groups: ReadonlySet<number>;
  readonly names: ReadonlySet<string>;
}
const NOBODY: Participants = { groups: new Set(), names: new Set() };

/** The groups, and the names with one of their groups, that are set whenever the node has matched. */
function participants(node: Matcher, nameOf: ReadonlyMap<number, string | undefined>): Participants {
  switch (node.kind) {
    case "sequence": {
      const parts = node.items.map((item) => participants(item, nameOf));
      return { groups: new Set(parts.flatMap((part) => [...part.groups])), names: new Set(parts.flatMap((part) => [...part.names])) };
    }
    case "choice": {
      const [first = NOBODY, ...others] = node.arms.map((arm) => participants(arm, nameOf));
      return {
        groups: new Set([...first.groups].filter((index) => others.every((arm) => arm.groups.has(index)))),
        names: new Set([...first.names].filter((name) => others.every((arm) => arm.names.has(name)))),
      };
    }
    case "group": {
      const inner = participants(node.body, nameOf);
      const name = nameOf.get(node.index);
      return { groups: new Set([...inner.groups, node.index]), names: name === undefined ? inner.names : new Set([...inner.names, name]) };
    }
    case "repeat":
      // Every iteration starts with its groups unset, so the last one decides.
      return node.min > 0 ? participants(node.body, nameOf) : NOBODY;
    case "look":
      return node.negated ? NOBODY : participants(node.body, nameOf);
    default:
      return NOBODY;
  }
}

/** Whether every way through the node passes the start of the text before it reads a character. */
export function isAnchored(node: Matcher): boolean {
  switch (node.kind) {
    case "textStart":
      return true;
    case "sequence":
      for (const item of node.items) {
        if (isAnchored(item)) return true;
        if (item.kind !== "look" && item.kind !== "wordBoundary" && item.kind !== "lineStart") return false;
      }
      return false;
    case "choice":
      return node.arms.every(isAnchored);
    case "group":
      return isAnchored(node.body);
    case "repeat":
      return node.min > 0 && isAnchored(node.body);
    default:
      return false;
  }
}

// ---- halves -------------------------------------------------------------------------

/**
 * Without u and v, a position can lie between the halves of a character. A text that starts or
 * ends there holds a half, which native text cannot keep.
 */
function pairCuts(pattern: ResolvedPattern): { readonly match: boolean; readonly groups: ReadonlySet<number> } {
  const groups = new Set<number>();
  if (pattern.points) return { match: false, groups };
  const { root } = pattern;
  const inside = (before: Edge, after: Edge): boolean => !isDisjoint(before.set, HIGH_HALVES) && !isDisjoint(after.set, LOW_HALVES);
  const end = endsWithRun(root) ? { set: complement(LOW_HALVES, MAX_UNIT), bound: true } : ANY_EDGE;
  const endsInside = inside(lastEdge(root, ANY_EDGE), end);
  const start = !endsInside && startsOutsidePairs(root) ? OUTSIDE_PAIRS : ANY_EDGE;
  visitWithEdges(root, start, end, (node, before, after) => {
    if (node.kind !== "group") return;
    if (inside(before, firstEdge(node.body, after)) || inside(lastEdge(node.body, before), after)) groups.add(node.index);
  });
  return { match: endsInside || inside(start, firstEdge(root, end)), groups };
}

/**
 * Whether the pattern ends with a run that takes every low half: nothing after it can fail, so
 * it takes as many characters as there are, and a low half does not follow the match.
 */
function endsWithRun(root: Matcher): boolean {
  let item = itemsOf(root).at(-1);
  while (item?.kind === "group") item = itemsOf(item.body).at(-1);
  return item?.kind === "repeat" && item.max === Infinity && !item.lazy && item.body.kind === "set" && isSubset(LOW_HALVES, item.body.set);
}

/** The place before a position that is not between two halves. */
const OUTSIDE_PAIRS: Edge = { set: complement(HIGH_HALVES, MAX_UNIT), bound: true };

/**
 * Whether the search finds no match that starts between two halves, given that none ends there.
 * It tries the first half before the second. When the pattern starts with an unbounded run over
 * a set with every half, a match from the second half on is a match from the first on as well.
 * The run must not prefer to be empty: after an empty match the search moves on by one half.
 * And no reference may name a group that starts with the run: with the first half in front, it
 * compares with another text.
 */
function startsOutsidePairs(root: Matcher): boolean {
  if (isAnchored(root)) return true;
  const opened = new Set<number>();
  let [item] = itemsOf(root);
  while (item?.kind === "group") {
    opened.add(item.index);
    [item] = itemsOf(item.body);
  }
  let compared = false;
  walk(root, (node) => (compared ||= node.kind === "reference" && node.groups.some((index) => opened.has(index))));
  return (
    !compared &&
    item?.kind === "repeat" && item.max === Infinity && item.min <= 1 && (!item.lazy || item.min === 1) &&
    item.body.kind === "set" && isSubset(HALVES, item.body.set)
  );
}

/**
 * The classes whose answer for some half differs from their answer for U+FFFD, which stands for
 * a lone half in native text. A high half that is always followed by a low half, and the
 * low half after it, are left out: together they are one character, which native code matches.
 */
export function halfClasses(pattern: ResolvedPattern): readonly SetMatcher[] {
  const found: SetMatcher[] = [];
  const only = (edge: Edge, set: CharSet): boolean => !edge.bound && edge.set.length > 0 && isSubset(edge.set, set);
  visitWithEdges(pattern.root, ANY_EDGE, ANY_EDGE, (node, before, after) => {
    if (node.kind !== "set" || !tellsHalves(node.set)) return;
    const paired = (isSubset(node.set, HIGH_HALVES) && only(after, LOW_HALVES)) || (isSubset(node.set, LOW_HALVES) && only(before, HIGH_HALVES));
    if (pattern.points || !paired) found.push(node);
  });
  return found;
}

function tellsHalves(set: CharSet): boolean {
  return has(set, 0xfffd) ? !isSubset(HALVES, set) : !isDisjoint(HALVES, set);
}

