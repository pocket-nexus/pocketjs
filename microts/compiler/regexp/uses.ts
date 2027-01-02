// What the program does with a pattern, and what the pattern needs for it: which positions of
// a match are kept, and whether `lastIndex` exists.

import { unreachable } from "../support/assert.ts";
import type { PatternFlags } from "./flags.ts";
import type { PatternIssue } from "./issues.ts";

/** The parts of a match that the program reads. */
export interface MatchReads {
  /** `all` when the match is used as an array or `m[i]` has a computed index. */
  readonly groups: "all" | readonly number[];
  /** `m[0]`, `m.index`, or a use that consumes the matched text. */
  readonly whole: boolean;
}

/** One place where a pattern is used. */
export type RegExpUse =
  | { readonly kind: "test" }
  | { readonly kind: "search" }
  | { readonly kind: "exec"; readonly reads: MatchReads }
  | { readonly kind: "match"; readonly reads: MatchReads }
  | { readonly kind: "matchAll"; readonly reads: MatchReads }
  /** The reads of the callback or of the `$` template. */
  | { readonly kind: "replace"; readonly reads: MatchReads }
  | { readonly kind: "replaceAll"; readonly reads: MatchReads }
  /** Every group becomes an element of the result. */
  | { readonly kind: "split" }
  | { readonly kind: "readLastIndex" }
  | { readonly kind: "writeLastIndex" }
  /** `source`, `flags`, a flag property, or the text of the pattern: constants. */
  | { readonly kind: "constant" };

export type RegExpUseKind = RegExpUse["kind"];

export interface RegExpNeeds {
  /** `test`: whether there is a match; `start`: where it starts; `span`: where it starts and ends. */
  readonly result: "test" | "start" | "span";
  /** The groups whose positions are kept. */
  readonly groups: ReadonlySet<number>;
  /** Some use tries every start position. With the flag y only `split` does: it ignores the flag. */
  readonly searches: boolean;
  /** The first use for which `lastIndex` exists, or undefined when the pattern has no state. */
  readonly state: RegExpUse | undefined;
}

export function needsOf(flags: PatternFlags, groupCount: number, uses: readonly RegExpUse[]): RegExpNeeds {
  const groups = new Set<number>();
  let result: RegExpNeeds["result"] = "test";
  const keep = (reads: MatchReads["groups"]): void => {
    for (let index = 1; index <= groupCount; index++) if (reads === "all" || reads.includes(index)) groups.add(index);
  };
  for (const use of uses) {
    switch (use.kind) {
      case "test":
        // The next search starts at the end of this match.
        if (flags.global || flags.sticky) result = "span";
        break;
      case "search":
        if (result === "test") result = "start";
        break;
      case "exec":
      case "match":
        // A match that is compared with null only is a test.
        if (use.reads.whole || flags.global || flags.sticky) result = "span";
        keep(use.kind === "match" && flags.global ? [] : use.reads.groups);
        break;
      case "matchAll":
      case "replace":
      case "replaceAll":
        result = "span";
        keep(use.reads.groups);
        break;
      case "split":
        result = "span";
        keep("all");
        break;
      case "readLastIndex":
      case "writeLastIndex":
      case "constant":
        break;
      default:
        return unreachable(use, "use");
    }
  }
  return { result, groups, searches: !flags.sticky || uses.some((use) => use.kind === "split"), state: firstUseOfState(flags, uses) };
}

/**
 * `lastIndex` exists when some use can see another value than 0 in it. The flags g and y make a
 * search start there. `replace` and `match` with g set it to 0 before they start; `search`
 * starts at 0 and puts the old value back; `matchAll` starts at it, and it is 0 unless another
 * use of this list writes it; `split` works on a copy that starts at 0. Without g and y nothing
 * but the program itself reads it, and only after the program has written it.
 */
function firstUseOfState(flags: PatternFlags, uses: readonly RegExpUse[]): RegExpUse | undefined {
  const write = uses.find((use) => use.kind === "writeLastIndex");
  if (!flags.global && !flags.sticky) return uses.some((use) => use.kind === "readLastIndex") ? write : undefined;
  return uses.find((use) => {
    switch (use.kind) {
      case "test":
      case "exec":
      case "readLastIndex":
      case "writeLastIndex":
        return true;
      case "match":
      case "replace":
        return !flags.global;
      case "search":
      case "matchAll":
      case "replaceAll":
      case "split":
      case "constant":
        return false;
      default:
        return unreachable(use, "use");
    }
  });
}

/** `matchAll` and `replaceAll` throw a TypeError for a pattern without the flag g. */
export function missingGlobal(flags: PatternFlags, use: RegExpUse): PatternIssue | undefined {
  if (flags.global || (use.kind !== "matchAll" && use.kind !== "replaceAll")) return undefined;
  const other = use.kind === "matchAll" ? "`match` or `exec` for the first match" : "`replace` for the first match";
  return {
    code: "MT2507",
    severity: "error",
    range: { start: 0, end: 0 },
    part: "flags",
    message: `\`${use.kind}\` needs a pattern with the flag g; JavaScript throws a TypeError here`,
    help: `add the flag g, or use ${other}`,
  };
}
