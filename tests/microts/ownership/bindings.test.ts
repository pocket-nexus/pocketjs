// A reference in the output of the ownership pass is exclusive only where a statement writes
// through it: the binding "mut" of a local that is only read would borrow its place, and
// everything around it, from all other names for nothing.

import { expect, test } from "bun:test";
import type { MirFn, MirProgram } from "../../../microts/compiler/mir/nodes.ts";
import { bindsOf, forEachPlace, forEachStmt, rvalueOf } from "../../../microts/compiler/mir/visit.ts";
import { mirStagesFrom } from "../../../microts/compiler/driver/stages-mir.ts";
import type { MirLocalId } from "../../../microts/compiler/support/ids.ts";
import { Batch } from "../../../microts/compiler/testing/fuzz/batch.ts";
import { randomArgumentsSource } from "./source-arguments.ts";
import { STD } from "./source-choices.ts";
import { randomTakenSource } from "./source-taken.ts";

/** The programs after the pass. Null for one that is rejected. */
function ownedPrograms(texts: readonly string[]): readonly (MirProgram | null)[] {
  const batch = new Batch(texts);
  return texts.map((_, i) => {
    const compiled = batch.compile(i);
    if (compiled.kind !== "accepted") return null;
    const { unit, session } = compiled.built;
    for (const stage of mirStagesFrom("built")) {
      stage.run(unit, session);
      if (stage.name === "ownership") break;
    }
    return unit.mir;
  });
}

/** The references the statements of a function make, with their bindings. */
function referencesOf(fn: MirFn): readonly { readonly local: MirLocalId; readonly name: string | null; readonly binding: string }[] {
  const made = new Set<MirLocalId>();
  if (fn.body === null) return [];
  forEachStmt(fn.body, (stmt) => {
    if (stmt.kind === "let" && rvalueOf(stmt)?.kind === "ref") made.add(stmt.local);
    if (stmt.kind === "forEach") made.add(stmt.item);
    if (stmt.kind === "match" || stmt.kind === "unwrap") for (const { local } of bindsOf(stmt)) made.add(local);
  });
  return [...made].flatMap((local) => {
    const { name, binding } = fn.locals.get(local);
    return binding === "value" ? [] : [{ local, name, binding }];
  });
}

/** The exclusive references of the program that no statement writes, moves from or lends for writing. */
function unneeded({ fns }: MirProgram): readonly string[] {
  return [...fns].flatMap((fn) => {
    const written = new Set<MirLocalId>();
    if (fn.body !== null) forEachStmt(fn.body, (stmt) =>
      forEachPlace(stmt, fn, ({ base }, access) => {
        if (base.kind === "local" && (access === "write" || access === "readWrite" || access === "borrowMut" || access === "move")) written.add(base.local);
      }),
    );
    return referencesOf(fn).flatMap(({ local, name, binding }) => (binding === "mut" && !written.has(local) ? [`${fn.name}: ${name ?? `_${local}`}`] : []));
  });
}

const TYPES = `${STD}interface P { n: i32 }
interface Q { p: P; ids: i32[]; u: U }
type U = { k: "a"; p: P } | { k: "b"; q: P };
function make(k: i32): Q { return { p: { n: k }, ids: [k], u: { k: "a", p: { n: k } } }; }
function points(k: i32): P[] { return [{ n: k }, { n: k + 1 }]; }
const all: Q[] = [make(1), make(2)];
const out: P[] = [];
`;

test.each([
  ["an element that is copied", "const b = points(1)[1]!; out.push(b);", ["b ref"]],
  ["a loop that copies its elements", "const ps: P[] = [{ n: 1 }]; for (const p of ps) { if (p.n > 0) out.push(p); }", ["p ref"]],
  ["an element that is written", "const b = all[1]!.p; b.n += 1;", ["b mut"]],
  ["a loop that writes its elements", "for (const q of all) q.p.n += 1;", ["q mut"]],
  ["a reference that is written below another one", "const q = all[1]!; const p = q.p; if (q.ids.length > 0) p.n += 1;", ["q mut", "p mut"]],
] as const)("%s", (_, body, expected) => {
  const [mir] = ownedPrograms([`${TYPES}export function f(): i32 { ${body} return out.length; }\n`]);
  const fn = [...(mir?.fns ?? [])].find(({ name }) => name === "f");
  expect(fn === undefined ? null : referencesOf(fn).map(({ name, binding }) => `${name} ${binding}`)).toEqual([...expected]);
});

test.each([["several places of one object", randomArgumentsSource], ["parts of values", randomTakenSource]] as const)("random programs with %s", (_, generate) => {
  const programs = ownedPrograms(Array.from({ length: 100 }, (_, i) => generate(2001 + i))).flatMap((mir) => mir ?? []);
  expect(programs.length).toBeGreaterThan(40);
  expect(programs.flatMap(unneeded)).toEqual([]);
  // There are references that are needed, so the test looks at something.
  expect(programs.flatMap((mir) => [...mir.fns].flatMap(referencesOf)).filter(({ binding }) => binding === "mut").length).toBeGreaterThan(20);
}, 60_000);
