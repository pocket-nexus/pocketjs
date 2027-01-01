/**
 * Functions that return a shared reference to what they would copy. Every `return` gives
 * a copy of a place below one parameter that is lent, or below one capability the
 * function has for reading, and every caller only inspects the result while the storage
 * stays as it is. The body is in its final form, so the references are checked with the
 * rules of references.ts.
 */

import type { FnId, MirLocalId } from "../../support/ids.ts";
import { op } from "../../mir/construct.ts";
import type { MirFn, MirStmt, Operand, Place, RetRef } from "../../mir/nodes.ts";
import { forEachPlace, forEachStmt, mapRvalues, rvalueOf } from "../../mir/visit.ts";
import { handedCaps } from "./access.ts";
import { Aliases, type PartOf } from "./alias.ts";
import { type Body, bodyOf, capMode, type OwnershipContext, rootLocal, setBinding } from "./context.ts";
import { locate, replaceStmt, statements } from "./edit.ts";
import type { CallEffects } from "./effects.ts";
import { Flow } from "./flow.ts";
import { namedOutsideCalls } from "./params.ts";

type Return = Extract<MirStmt, { readonly kind: "return" }>;
type Let = Extract<MirStmt, { readonly kind: "let" }>;

interface Candidate {
  readonly target: RetRef;
  readonly returns: readonly { readonly stmt: Return; readonly copy: Let; readonly place: Place }[];
}

export function returnReferences(cx: OwnershipContext, effects: CallEffects): void {
  const candidates = new Map<FnId, Candidate>();
  const fixed = namedOutsideCalls(cx.program);
  for (const fn of cx.program.fns) {
    const found = fixed.has(fn.id) ? null : candidateOf(cx, fn);
    if (found !== null) candidates.set(fn.id, found);
  }
  const bodies = [...cx.program.fns].flatMap((fn) => bodyOf(fn) ?? []);
  for (let changed = candidates.size > 0; changed; ) {
    changed = false;
    for (const body of bodies) for (const callee of refusedBy(cx, body, effects, candidates)) changed = candidates.delete(callee) || changed;
  }
  for (const [id, { target, returns }] of candidates) {
    const fn = cx.program.fns.get(id);
    fn.retRef = target;
    for (const { stmt, copy, place } of returns) {
      stmt.value = op.borrow(place);
      if (fn.body !== null) replaceStmt(fn.body, copy, []);
    }
  }
  for (const body of bodies) {
    const results = resultsOf(body, candidates);
    for (const { stmt } of results) if (stmt.kind === "let") setBinding(body.fn, stmt.local, "ref");
    if (results.length > 0) copyFromReferences(cx, body);
  }
}

/** Null when some `return` gives a value that is not a copy of such a place. */
function candidateOf(cx: OwnershipContext, fn: MirFn): Candidate | null {
  const body = bodyOf(fn);
  const isCalled = fn.role === "function" || fn.role === "closure" || fn.role === "dispatch";
  if (body === null || !isCalled || cx.copyable(fn.ret)) return null;
  const aliases = new Aliases(cx, body);
  const copies = new Map<MirLocalId, Let>();
  const returned: Return[] = [];
  forEachStmt(body.block, (stmt) => {
    if (stmt.kind === "return") returned.push(stmt);
    if (stmt.kind === "let" && stmt.value?.kind === "clone") copies.set(stmt.local, stmt);
  });
  const targets: RetRef[] = [];
  const returns = returned.flatMap((stmt) => {
    const local = stmt.value?.kind === "move" && stmt.value.place.proj.length === 0 ? rootLocal(stmt.value.place) : null;
    const copy = local === null ? undefined : copies.get(local);
    const source = copy?.value?.kind === "clone" ? copy.value.value : null;
    if (copy === undefined || source === null || source.kind === "const" || !comesBefore(body, copy, stmt)) return [];
    const target = targetOf(fn, aliases, source.place);
    if (target === null) return [];
    targets.push(target);
    return [{ stmt, copy, place: source.place }];
  });
  const [target] = targets;
  return target !== undefined && returns.length === returned.length && targets.every((other) => sameTarget(target, other)) ? { target, returns } : null;
}

/** Nothing happens between the copy and the `return`, so nothing else uses the copy. */
function comesBefore(body: Body, copy: Let, stmt: Return): boolean {
  const { block, at } = locate(body.block, stmt);
  return block.stmts[at - 1] === copy;
}

/** The place is reached through shared references alone, from a lent parameter or a capability that is held for reading. */
function targetOf(fn: MirFn, aliases: Aliases, place: Place): RetRef | null {
  const { place: { base }, via } = aliases.resolve(place);
  if (!via.every((local) => fn.locals.get(local).binding === "ref")) return null;
  if (base.kind === "cap") return capMode(fn, base.cap) === "shared" ? { kind: "cap", cap: base.cap } : null;
  if (base.kind !== "local") return null;
  return fn.params.includes(base.local) && fn.locals.get(base.local).binding === "ref" ? { kind: "param", local: base.local } : null;
}

function sameTarget(a: RetRef, b: RetRef): boolean {
  return a.kind === "param" ? b.kind === "param" && a.local === b.local : b.kind === "cap" && a.cap === b.cap;
}

/** A call reads an operand in a capability it hands on for writing. With values in place of the references there is none: see modes.ts. */
function readsHanded(cx: OwnershipContext, { block }: Body, flow: Flow): boolean {
  return statements(block).some((stmt) => {
    const handed = handedCaps(cx.program, stmt).filter(({ mode }) => mode === "exclusive");
    return flow.accesses(stmt).some(({ storage: { place: { base } }, effect }) => effect !== "write" && base.kind === "cap" && handed.some(({ cap }) => cap === base.cap));
  });
}

interface Result {
  readonly stmt: MirStmt;
  readonly callee: FnId;
  readonly args: readonly Operand[];
}

function resultsOf({ block }: Body, candidates: ReadonlyMap<FnId, Candidate>): readonly Result[] {
  return statements(block).flatMap((stmt) => {
    const value = rvalueOf(stmt);
    return value?.kind === "call" && candidates.has(value.fn) ? [{ stmt, callee: value.fn, args: value.args }] : [];
  });
}

/** The candidates one of whose results in the body has to be a value. */
function refusedBy(cx: OwnershipContext, body: Body, effects: CallEffects, candidates: ReadonlyMap<FnId, Candidate>): readonly FnId[] {
  const results = resultsOf(body, candidates).filter(({ stmt }) => stmt.kind !== "eval");
  if (results.length === 0) return [];
  const used = usedUp(body);
  const parts: PartOf[] = [];
  const makers = new Map<MirLocalId, FnId>();
  const refused: FnId[] = [];
  for (const { stmt, callee, args } of results) {
    const place = stmt.kind === "let" && !used.has(stmt.local) ? sourceOf(cx, callee, args, candidates) : null;
    if (stmt.kind !== "let" || place === null) refused.push(callee);
    else {
      parts.push({ local: stmt.local, place });
      makers.set(stmt.local, callee);
    }
  }
  if (refused.length > 0) return refused;
  const { locals } = body.fn;
  for (const { local } of parts) setBinding(body.fn, local, "ref");
  const flow = new Flow(cx, body, effects, parts);
  const isRefused = flow.conflicts().length > 0 || readsHanded(cx, body, flow);
  for (const { local } of parts) locals.get(local).binding = "value";
  // A result also keeps the references its argument was reached through in use.
  return isRefused ? [...makers.values()] : [];
}

/** The storage the result of the call points into. */
function sourceOf(cx: OwnershipContext, callee: FnId, args: readonly Operand[], candidates: ReadonlyMap<FnId, Candidate>): Place | null {
  const target = candidates.get(callee)?.target;
  if (target === undefined) return null;
  const { params, ret } = cx.program.fns.get(callee);
  if (target.kind === "cap") return { base: { kind: "cap", cap: target.cap }, proj: [], ty: ret };
  const arg = args[params.indexOf(target.local)];
  return arg?.kind === "borrow" ? arg.place : null;
}

/** The locals that are moved from, written or lent for writing. */
function usedUp({ fn, block }: Body): ReadonlySet<MirLocalId> {
  const used = new Set<MirLocalId>();
  forEachStmt(block, (stmt) =>
    forEachPlace(stmt, fn, ({ base }, access) => {
      const inspects = access === "read" || access === "borrow";
      if (base.kind === "local" && !inspects) used.add(base.local);
    }),
  );
  return used;
}

/** The reasons for a copy out of a value local do not hold for a result that is a reference. */
function copyFromReferences(cx: OwnershipContext, body: Body): void {
  const aliases = new Aliases(cx, body);
  const isReference = (place: Place) => {
    const root = rootLocal(aliases.resolve(place).place);
    return root !== null && body.fn.locals.get(root).binding !== "value";
  };
  forEachStmt(body.block, (stmt) =>
    mapRvalues(stmt, (value) => {
      const ofValue = value.kind === "clone" && (value.reason === "live-after-consume" || value.reason === "loop-carried");
      return ofValue && value.value.kind !== "const" && isReference(value.value.place) ? { ...value, reason: "borrowed-source" } : value;
    }),
  );
}
