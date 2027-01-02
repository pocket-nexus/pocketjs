// The form of a pattern that the analyses and both generators read: every class is a set of
// characters with the flags i, m and s applied, and nothing depends on a flag any more except
// what a character is (`ResolvedPattern.points`).

import type { CharSet } from "./sets.ts";
import type { PatternSyntax, TextRange } from "./syntax.ts";
import type { FoldMode } from "./unicode.ts";

/** The groups inside a repeated or negated part: indices above `before`, up to `after`. */
export interface GroupSpan {
  readonly before: number;
  readonly after: number;
}

export type Matcher =
  | SetMatcher
  /** The items in order; without items it matches the empty text. No item is a sequence. */
  | (TextRange & { readonly kind: "sequence"; readonly items: readonly Matcher[] })
  /** The first arm that leads to a match. */
  | (TextRange & { readonly kind: "choice"; readonly arms: readonly Matcher[] })
  | (TextRange & { readonly kind: "group"; readonly index: number; readonly body: Matcher })
  | RepeatMatcher
  | (TextRange & { readonly kind: "look"; readonly behind: boolean; readonly negated: boolean; readonly body: Matcher; readonly groups: GroupSpan })
  | (TextRange & { readonly kind: "textStart" })
  /** The start of the text or after a line end. */
  | (TextRange & { readonly kind: "lineStart" })
  | (TextRange & { readonly kind: "textEnd" })
  | (TextRange & { readonly kind: "lineEnd" })
  | (TextRange & { readonly kind: "wordBoundary"; readonly negated: boolean; readonly word: CharSet })
  /** The text of the group that took part, the empty text when none did. Several groups share a name. */
  | (TextRange & { readonly kind: "reference"; readonly groups: readonly number[]; readonly fold: FoldMode | undefined })
  /** Run-time text, literally. */
  | (TextRange & { readonly kind: "hole"; readonly hole: number; readonly fold: FoldMode | undefined });

/** One character of the set. */
export type SetMatcher = TextRange & { readonly kind: "set"; readonly set: CharSet };

export type RepeatMatcher = TextRange & {
  readonly kind: "repeat";
  readonly body: Matcher;
  readonly min: number;
  /** At least 1 and at least `min`; Infinity without a bound. Never `{1,1}`. */
  readonly max: number;
  readonly lazy: boolean;
  readonly groups: GroupSpan;
};

export interface ResolvedPattern {
  readonly syntax: PatternSyntax;
  readonly root: Matcher;
  /** Whether a character is a code point. */
  readonly points: boolean;
}

/** Whether the part can match the empty text. An upper bound: assertions count as true. */
export function canBeEmpty(node: Matcher): boolean {
  switch (node.kind) {
    case "set":
      return false;
    case "sequence":
      return node.items.every(canBeEmpty);
    case "choice":
      return node.arms.some(canBeEmpty);
    case "group":
      return canBeEmpty(node.body);
    case "repeat":
      return node.min === 0 || canBeEmpty(node.body);
    default:
      return true;
  }
}

/** The parts directly inside a node. */
export function childrenOf(node: Matcher): readonly Matcher[] {
  switch (node.kind) {
    case "sequence":
      return node.items;
    case "choice":
      return node.arms;
    case "group":
    case "repeat":
    case "look":
      return [node.body];
    default:
      return [];
  }
}

/** Calls `visit` for the node and everything inside it, from outside to inside. */
export function walk(node: Matcher, visit: (node: Matcher) => void): void {
  visit(node);
  for (const child of childrenOf(node)) walk(child, visit);
}

/** The items of a sequence, or the node itself. */
export function itemsOf(node: Matcher): readonly Matcher[] {
  return node.kind === "sequence" ? node.items : [node];
}

/**
 * The matcher with only the groups of `keep`; the others stay as plain parts. A group that a
 * reference names is always kept.
 */
export function keepGroups(root: Matcher, keep: ReadonlySet<number>): Matcher {
  const kept = new Set(keep);
  walk(root, (node) => {
    if (node.kind === "reference") for (const index of node.groups) kept.add(index);
  });
  const strip = (node: Matcher): Matcher => {
    switch (node.kind) {
      case "sequence": {
        const items = node.items.flatMap((item) => itemsOf(strip(item)));
        const [only] = items;
        return only !== undefined && items.length === 1 ? only : { ...node, items };
      }
      case "choice":
        return { ...node, arms: node.arms.map(strip) };
      case "group":
        return kept.has(node.index) ? { ...node, body: strip(node.body) } : strip(node.body);
      case "repeat":
      case "look":
        return { ...node, body: strip(node.body) };
      default:
        return node;
    }
  };
  return strip(root);
}

/** The indices of the groups inside the node. */
export function groupsIn(node: Matcher): readonly number[] {
  const groups: number[] = [];
  walk(node, (inner) => {
    if (inner.kind === "group") groups.push(inner.index);
  });
  return groups;
}
