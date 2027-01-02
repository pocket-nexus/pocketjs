// How two states compare the parts they are made of, and what one part for both is.

import { bug } from "../support/assert.ts";
import type { LocalId } from "../support/ids.ts";
import type { StoredDup } from "./alias-pairs.ts";
import { contains, isExactPath, mergePaths, type Path, samePath, upTo } from "./alias-paths.ts";
import type { Alias } from "./alias-state.ts";

/** The pairs of `list` that are not in `known` as the same objects. Two states that come from one begin with the same pairs. */
export function missingIn(known: readonly StoredDup[], list: readonly StoredDup[]): readonly StoredDup[] {
  let shared = 0;
  while (shared < list.length && list[shared] === known[shared]) shared++;
  if (shared === list.length) return [];
  const others = new Set(known.slice(shared));
  return list.slice(shared).filter((dup) => !others.has(dup));
}

/** The slots that say something: those that are one slot in every execution and are in no other one of the list. */
export function withoutRepeats(paths: readonly Path[]): Path[] {
  const out: Path[] = [];
  for (const path of paths) if (isExactPath(path) && !out.some((slot) => contains(slot, path))) out.push(path);
  return out;
}

export function samePaths(a: readonly Path[], b: readonly Path[]): boolean {
  return a.length === b.length && a.every((path) => b.some((other) => samePath(path, other)));
}

export function sameTables<V>(a: ReadonlyMap<LocalId, V>, b: ReadonlyMap<LocalId, V>, same: (a: V, b: V) => boolean): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) {
    const other = b.get(key);
    if (other === undefined || !same(value, other)) return false;
  }
  return true;
}

/** One initialisation gives a local the same steps every time; only the positions differ. */
export function joinAlias(a: Alias, b: Alias, widen: boolean): Alias {
  const path = mergePaths(a.path, b.path, widen) ?? commonPart(a.path, b.path);
  return { ...a, path };
}

function commonPart(a: Path, b: Path): Path {
  if (a.root !== b.root) return bug("a binding alias names places with two roots");
  let length = 0;
  while (length < a.steps.length && length < b.steps.length && mergePaths(upTo(a, length + 1), upTo(b, length + 1), false) !== null) length++;
  return { ...upTo(a, length), deep: true };
}
