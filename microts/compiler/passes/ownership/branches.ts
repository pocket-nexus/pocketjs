/**
 * A value that one path or another gives a local, and that is only read afterwards:
 *
 *   let v: T                          let made: T; let v: &T
 *   if c { v = clone(&a.x) }          if c { v = ref a.x }
 *   else { v = f() }                  else { made = f(); v = ref made }
 *   … &v …                            … &v …
 *
 * The local becomes a reference that each path binds. Where a path copies a place, the
 * reference names the place; where a path makes a value, the value has a local of its own
 * beside the reference. A path keeps its copy when what it copies goes out of scope before
 * the reference, or is written, moved or lent for writing while the reference is in use.
 *
 * The bodies are in their final form, so the references are checked with the rules of
 * references.ts. Two references that only read get in each other's way only when one is
 * derived from the other, so the locals that do not depend on each other are judged
 * together, on one solution for the body.
 */

import type { MirLocalId } from "../../support/ids.ts";
import { rv } from "../../mir/construct.ts";
import type { MirStmt, Place } from "../../mir/nodes.ts";
import { definiteInit } from "../../mir/verify.ts";
import { bindsOf, forEachPlace, forEachStmt } from "../../mir/visit.ts";
import { Aliases, type Storage } from "./alias.ts";
import { type Body, localPlace, newLocal, type OwnershipContext, setBinding } from "./context.ts";
import { Edits, type Let } from "./edit.ts";
import type { CallEffects } from "./effects.ts";
import { Flow } from "./flow.ts";
import { Layout } from "./layout.ts";
import { copyFromReferences, readsHanded, returnedParts } from "./returns.ts";

type Assign = Extract<MirStmt, { readonly kind: "assign" }>;

interface Candidate {
  readonly local: MirLocalId;
  readonly declaration: Let;
  /** One on each path to a use. */
  readonly assignments: readonly Assign[];
  /** The copies that the reference could stand for. Null until the candidate is judged for the first time. */
  lent: ReadonlyMap<Assign, Place> | null;
}

export function lendPerPath(cx: OwnershipContext, body: Body, effects: CallEffects): void {
  // A reference in the place of a value keeps its source in use, so a candidate is judged on the body the ones it depends on have left.
  for (let pending = candidates(cx, body); pending.length > 0; ) {
    const trials = independent(cx, body, pending).map((candidate) => new Trial(body, candidate));
    edit(body, (edits) => trials.forEach((trial) => trial.bind(edits)));
    judge(cx, body, effects, trials);
    edit(body, (edits) => trials.forEach((trial) => trial.isRefused && trial.undo(edits)));
    copyFromReferences(cx, body);
    const accepted = new Set(trials.flatMap((trial) => (trial.isRefused ? [] : [trial.candidate])));
    pending = pending.filter((candidate) => !accepted.has(candidate) && candidate.lent?.size !== 0);
  }
}

function edit({ block }: Body, make: (edits: Edits) => void): void {
  const edits = new Edits();
  make(edits);
  edits.apply(block);
}

/** The locals without a value at their declaration that every path assigns at most once as a whole, that hold a copy on some path, and that are only read. */
function candidates(cx: OwnershipContext, { fn, block }: Body): readonly Candidate[] {
  const declarations = new Map<MirLocalId, Let>();
  const assignments = new Map<MirLocalId, Assign[]>();
  const excluded = new Set<MirLocalId>();
  forEachStmt(block, (stmt) => {
    if (stmt.kind === "let" && stmt.value === null && fn.locals.get(stmt.local).binding === "value" && !cx.copyable(fn.locals.get(stmt.local).ty)) {
      declarations.set(stmt.local, stmt);
      assignments.set(stmt.local, []);
    }
    forEachPlace(stmt, fn, (place, access) => {
      if (place.base.kind !== "local") return;
      const { local } = place.base;
      if (access === "write" && stmt.kind === "assign" && place.proj.length === 0) assignments.get(local)?.push(stmt);
      else if (access !== "read" && access !== "borrow" && !(access === "bind" && bindsCopies(cx, { fn }, stmt))) excluded.add(local);
    });
  });
  const copied = [...declarations].filter(([local]) => !excluded.has(local) && (assignments.get(local) ?? []).some(({ value }) => value.kind === "clone"));
  if (copied.length === 0) return [];
  for (const { local } of definiteInit(fn).overwrites) excluded.add(local);
  return copied.flatMap(([local, declaration]) => (excluded.has(local) ? [] : [{ local, declaration, assignments: assignments.get(local) ?? [], lent: null }]));
}

/** What the pattern takes out of the value is a bitwise copy. */
function bindsCopies(cx: OwnershipContext, { fn }: Pick<Body, "fn">, stmt: MirStmt): boolean {
  return (stmt.kind === "match" || stmt.kind === "unwrap") && bindsOf(stmt).every(({ local }) => fn.locals.get(local).binding !== "value" || cx.copyable(fn.locals.get(local).ty));
}

/** The candidates with copies to lend none of which takes its value from another candidate. Of two that do, the first one comes first. */
function independent(cx: OwnershipContext, body: Body, pending: readonly Candidate[]): readonly Candidate[] {
  const aliases = new Aliases(cx, body, returnedParts(cx, body));
  const layout = new Layout(body.fn, body.block);
  const waiting = new Set(pending.map(({ local }) => local));
  const taken = new Set<MirLocalId>();
  return pending.filter((candidate) => {
    const sources = copiedPlaces(candidate).flatMap(([, place]) => aliases.all(place)).flatMap(({ place: { base }, via }) => [...via, ...(base.kind === "local" ? [base.local] : [])]);
    const related = [candidate.local, ...sources.filter((local) => waiting.has(local))];
    const isFree = related.every((local) => !taken.has(local));
    if (isFree) candidate.lent ??= copiesInScope(aliases, layout, candidate);
    if (candidate.lent?.size === 0) return false;
    for (const local of related) taken.add(local);
    return isFree;
  });
}

function copiedPlaces({ assignments }: Candidate): readonly (readonly [Assign, Place])[] {
  return assignments.flatMap((stmt) => (stmt.value.kind === "clone" && stmt.value.value.kind !== "const" ? [[stmt, stmt.value.value.place] as const] : []));
}

/** The assignments that copy a place which is in scope wherever the local is, with that place. */
function copiesInScope(aliases: Aliases, layout: Layout, candidate: Candidate): ReadonlyMap<Assign, Place> {
  const declaration = layout.of(candidate.declaration);
  const isVisible = (local: MirLocalId) => declaration !== undefined && layout.isAround(local, declaration);
  return new Map(copiedPlaces(candidate).filter(([stmt, place]) => aliases.at(place, stmt).every(({ place: { base } }) => base.kind !== "local" || isVisible(base.local))));
}

/** A candidate as a reference in the body. */
class Trial {
  isRefused = false;
  private readonly bindings = new Map<Assign, MirStmt>();
  /** What the edit added, with the statement it took the place of. */
  private readonly added: (readonly [now: MirStmt, old: Assign | null])[] = [];
  private readonly mutable: boolean;

  constructor(
    private readonly body: Body,
    readonly candidate: Candidate,
  ) {
    this.mutable = body.fn.locals.get(candidate.local).mutable;
  }

  bind(edits: Edits): void {
    const { fn } = this.body;
    const { local, declaration, assignments } = this.candidate;
    const { ty } = fn.locals.get(local);
    setBinding(fn, local, "ref");
    fn.locals.get(local).mutable = false;
    const target = localPlace(fn, local);
    const isMade = assignments.some((stmt) => !this.lent.has(stmt));
    const made = isMade ? newLocal(fn, { name: "made", ty, span: declaration.span }) : null;
    if (made !== null) {
      const value: MirStmt = { kind: "let", local: made, value: null, span: declaration.span };
      edits.insertBefore(declaration, value);
      this.added.push([value, null]);
    }
    for (const stmt of assignments) {
      const from = this.lent.get(stmt) ?? (made === null ? null : localPlace(fn, made));
      if (from === null) continue;
      const binding: MirStmt = { kind: "assign", place: target, value: rv.ref(from), span: stmt.span };
      this.bindings.set(stmt, binding);
      const now: readonly MirStmt[] = this.lent.has(stmt) || made === null ? [binding] : [{ ...stmt, place: localPlace(fn, made) }, binding];
      edits.replace(stmt, now);
      now.forEach((each, i) => this.added.push([each, i === 0 ? stmt : null]));
    }
  }

  /** The local for the values stays in the table without a declaration, until the table is compacted. */
  undo(edits: Edits): void {
    for (const [now, old] of this.added) edits.replace(now, old === null ? [] : [old]);
    const info = this.body.fn.locals.get(this.candidate.local);
    info.binding = "value";
    info.mutable = this.mutable;
  }

  /** What the reference names is not one the borrow rules let it name. When no copy is to blame, no part of the change stands. */
  refuse(storages: readonly Storage[]): void {
    const sites = new Set(storages.flatMap(({ bound }) => bound.map(({ stmt }) => stmt)));
    const kept = new Map([...this.lent].filter(([assignment]) => !sites.has(this.bindings.get(assignment) ?? assignment)));
    this.candidate.lent = kept.size < this.lent.size ? kept : new Map();
    this.isRefused = true;
  }

  get lent(): ReadonlyMap<Assign, Place> {
    return this.candidate.lent ?? new Map();
  }
}

/** Refuses the references of a body that Rust does not accept. */
function judge(cx: OwnershipContext, body: Body, effects: CallEffects, trials: readonly Trial[]): void {
  const flow = new Flow(cx, body, effects, returnedParts(cx, body));
  const byLocal = new Map(trials.map((trial) => [trial.candidate.local, trial]));
  /** The references each candidate is derived from: it keeps them in use. */
  const dependents = new Map<MirLocalId, Trial[]>();
  for (const trial of trials) {
    for (const via of new Set(flow.aliases.all(localPlace(body.fn, trial.candidate.local)).flatMap((storage) => storage.via))) {
      const known = dependents.get(via);
      if (known === undefined) dependents.set(via, [trial]);
      else known.push(trial);
    }
  }
  const refused = new Map<Trial, Storage[]>();
  const blame = (among: Iterable<Trial>, storage: Storage) => {
    for (const trial of among) refused.set(trial, [...(refused.get(trial) ?? []), storage]);
  };
  const named = (storages: readonly Storage[]) => new Set(storages.flatMap(({ via }) => via.flatMap((local) => byLocal.get(local) ?? [])));

  for (const { stmt, loan, against } of flow.conflicts()) {
    const own = named([loan.storage, ...against.map(({ storage }) => storage)]);
    const keeping = own.size > 0 ? own : (dependents.get(loan.local) ?? []).filter(({ candidate }) => flow.isInUse(candidate.local, stmt));
    blame([...keeping].length > 0 ? keeping : trials, loan.storage);
  }
  for (const storage of readsHanded(cx, body, flow)) {
    const own = named([storage]);
    blame(own.size > 0 ? own : trials, storage);
  }
  for (const [trial, storages] of refused) trial.refuse(storages);
}
