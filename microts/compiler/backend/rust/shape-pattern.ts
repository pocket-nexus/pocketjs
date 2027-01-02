// What a pattern says of a variable beyond its name: whether the program uses it at all, and
// whether it is written.

import type { Block, Pattern } from "./ast.ts";
import { pat } from "./build.ts";
import { mapBound, mapPatterns } from "./rust-walk.ts";
import { type BodyFacts, Evaluation } from "./shape-effects.ts";

/** A part that is bound and not used is left out. A `let` of a variable alone keeps its name. */
export function withoutUnusedParts(body: Block, uses: ReadonlyMap<string, number>): Block {
  return mapPatterns(body, (pattern) => {
    if (pattern.kind === "ident") return pattern;
    const named = mapBound(pattern, (bound) => (bound.sub === null && (uses.get(bound.name) ?? 0) === 0 ? pat.wildcard : bound));
    return named.kind === "struct" ? withoutUnusedFields(named) : named;
  });
}

function withoutUnusedFields(pattern: Extract<Pattern, { readonly kind: "struct" }>): Pattern {
  const fields = pattern.fields.filter((field) => field.pat.kind !== "wildcard");
  return fields.length === pattern.fields.length ? pattern : { ...pattern, fields, rest: true };
}

/**
 * Takes the variables the body does not write out of `facts.mutable`, and their `mut` out of
 * the body. A write of MIR can have no counterpart in Rust: an exclusive reference that is
 * only read through becomes a look at the place.
 */
export function withoutUnusedMut(body: Block, facts: BodyFacts): Block {
  if (facts.mutable.size === 0) return body;
  const evaluation = new Evaluation(facts);
  evaluation.inside(body);
  const written = new Set<string | number>();
  for (const { path: [root], use } of evaluation.effects().accesses) if (use === "exclusive" && root !== undefined) written.add(root);
  const unused = new Set([...facts.mutable].filter((name) => !written.has(name)));
  if (unused.size === 0) return body;
  for (const name of unused) facts.mutable.delete(name);
  return mapPatterns(body, (pattern) => mapBound(pattern, (bound) => (bound.mutable && !bound.byRef && unused.has(bound.name) ? { ...bound, mutable: false } : bound)));
}
