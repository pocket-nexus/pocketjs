/**
 * Functions that return a shared reference to what they would copy. Every `return` gives
 * a copy of a place below one parameter that is lent, or below one capability the
 * function has for reading, and every caller only inspects the result while the storage
 * stays as it is. A function that returns the result of such a function, called with a place
 * of the same origin, hands the reference on. The body is in its final form, so the
 * references are checked with the rules of references.ts.
 */

import type { FnId, MirLocalId } from "../../support/ids.ts";
import { op } from "../../mir/construct.ts";
import type { MirFn, MirStmt, Operand, Place, RetRef } from "../../mir/nodes.ts";
import { forEachPlace, forEachStmt, mapRvalues, rvalueOf } from "../../mir/visit.ts";
import { handedCaps } from "./access.ts";
import { Aliases, type PartOf, type Storage } from "./alias.ts";
import { callersIn } from "./call-graph.ts";
import { type Body, bodyOf, capMode, localPlace, type OwnershipContext, rootLocal, setBinding } from "./context.ts";
import { Edits, statements } from "./edit.ts";
import type { CallEffects } from "./effects.ts";
import { Flow } from "./flow.ts";
import { Layout } from "./layout.ts";
import { namedOutsideCalls } from "./params.ts";

type Return = Extract<MirStmt, { readonly kind: "return" }>;
type Let = Extract<MirStmt, { readonly kind: "let" }>;

interface Returned {
  readonly stmt: Return;
  /** The statement before it, which makes the copy or calls the function whose reference goes on. */
  readonly source: Let;
  readonly from: { readonly kind: "copy"; readonly place: Place } | { readonly kind: "call"; readonly callee: FnId };
}

interface Candidate {
  readonly target: RetRef;
  readonly returns: readonly Returned[];
}

export function returnReferences(cx: OwnershipContext, effects: CallEffects): void {
  const candidates = new Map<FnId, Candidate>();
  const fixed = namedOutsideCalls(cx.program);
  const callers = callersIn(cx.program);
  // A function that was none can become a candidate when one it calls does.
  const open = new Set<FnId>();
  for (const { id } of cx.program.fns) if (!fixed.has(id)) open.add(id);
  while (open.size > 0) {
    for (const fn of cx.program.fns) {
      const candidate = open.delete(fn.id) ? candidateOf(cx, fn, candidates) : null;
      if (candidate === null) continue;
      candidates.set(fn.id, candidate);
      for (const caller of callers(fn.id)) if (!fixed.has(caller) && !candidates.has(caller)) open.add(caller);
    }
  }
  const bodies = [...cx.program.fns].flatMap((fn) => bodyOf(fn) ?? []);
  // What a body refuses depends on whether it is a candidate itself and on which of the functions it calls are.
  const pending = new Set(candidates.size > 0 ? bodies.map(({ fn }) => fn.id) : []);
  const refuse = (id: FnId) => {
    if (candidates.delete(id)) for (const other of [id, ...callers(id)]) pending.add(other);
  };
  while (pending.size > 0) {
    for (const body of bodies) if (pending.delete(body.fn.id)) for (const callee of refusedBy(cx, body, effects, candidates)) refuse(callee);
    for (const [id, { returns }] of candidates) if (returns.some(({ from }) => from.kind === "call" && !candidates.has(from.callee))) refuse(id);
  }
  for (const [id, { target, returns }] of candidates) {
    const fn = cx.program.fns.get(id);
    fn.retRef = target;
    const edits = new Edits();
    for (const { stmt, source, from } of returns) {
      stmt.value = op.borrow(from.kind === "copy" ? from.place : localPlace(fn, source.local));
      if (from.kind === "copy") edits.replace(source, []);
    }
    if (fn.body !== null) edits.apply(fn.body);
  }
  for (const body of bodies) {
    const results = resultsOf(body, candidates);
    for (const { stmt } of results) if (stmt.kind === "let") setBinding(body.fn, stmt.local, "ref");
    if (results.length > 0) copyFromReferences(cx, body);
  }
}

/** Null when some `return` gives a value that is not a copy of such a place. */
function candidateOf(cx: OwnershipContext, fn: MirFn, candidates: ReadonlyMap<FnId, Candidate>): Candidate | null {
  const body = bodyOf(fn);
  const isCalled = fn.role === "function" || fn.role === "closure" || fn.role === "dispatch";
  if (body === null || !isCalled || cx.copyable(fn.ret)) return null;
  const aliases = new Aliases(cx, body);
  const sources = new Map<MirLocalId, Let>();
  const returned: Return[] = [];
  forEachStmt(body.block, (stmt) => {
    cx.work.count(1);
    if (stmt.kind === "return") returned.push(stmt);
    if (stmt.kind === "let" && (stmt.value?.kind === "clone" || stmt.value?.kind === "call")) sources.set(stmt.local, stmt);
  });
  // Nothing happens between the two, so nothing else uses the value.
  const layout = returned.length === 0 ? null : new Layout(fn, body.block);
  const returns: Returned[] = [];
  let target: RetRef | null = null;
  // The calls of the function itself come last: what they return is known from the other ones.
  const again: Returned[] = [];
  for (const stmt of returned) {
    const local = stmt.value?.kind === "move" && stmt.value.place.proj.length === 0 ? rootLocal(stmt.value.place) : null;
    const source = local === null ? undefined : sources.get(local);
    if (source === undefined || layout?.before(stmt) !== source) return null;
    if (source.value?.kind === "call" && source.value.fn === fn.id) {
      again.push({ stmt, source, from: { kind: "call", callee: fn.id } });
      continue;
    }
    const found = originOf(cx, source, candidates);
    const own = found === null ? null : targetOf(fn, aliases, found.place);
    if (found === null || own === null || (target !== null && !sameTarget(target, own))) return null;
    target = own;
    returns.push({ stmt, source, from: found.from });
  }
  if (target === null) return null;
  for (const { source } of again) {
    const place = source.value?.kind === "call" ? sourceOf(cx, fn.id, source.value.args, target) : null;
    const own = place === null ? null : targetOf(fn, aliases, place);
    if (own === null || !sameTarget(target, own)) return null;
  }
  return { target, returns: [...returns, ...again] };
}

/** The place the value is a copy of, or the one the function it comes from returns a reference into. */
function originOf(cx: OwnershipContext, { value }: Let, candidates: ReadonlyMap<FnId, Candidate>): { readonly place: Place; readonly from: Returned["from"] } | null {
  if (value?.kind === "clone") return value.value.kind === "const" ? null : { place: value.value.place, from: { kind: "copy", place: value.value.place } };
  if (value?.kind !== "call") return null;
  const place = sourceOf(cx, value.fn, value.args, candidates.get(value.fn)?.target ?? null);
  return place === null ? null : { place, from: { kind: "call", callee: value.fn } };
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

/** What a call reads through an operand in a capability it hands on for writing. With values in place of the references there is none: see modes.ts. */
export function readsHanded(cx: OwnershipContext, { block }: Body, flow: Flow): readonly Storage[] {
  return statements(block).flatMap((stmt) => {
    const handed = handedCaps(cx.program, stmt).filter(({ mode }) => mode === "exclusive");
    if (handed.length === 0) return [];
    return flow.accesses(stmt).flatMap(({ storage, effect }) => {
      const { base } = storage.place;
      return effect !== "write" && base.kind === "cap" && handed.some(({ cap }) => cap === base.cap) ? [storage] : [];
    });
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
  const handedOn = new Set<MirStmt>(candidates.get(body.fn.id)?.returns.map(({ stmt }) => stmt));
  const used = usedUp(body, handedOn);
  const parts: PartOf[] = [];
  const makers = new Map<MirLocalId, FnId>();
  const refused: FnId[] = [];
  for (const { stmt, callee, args } of results) {
    const place = stmt.kind === "let" && !used.has(stmt.local) ? sourceOf(cx, callee, args, candidates.get(callee)?.target ?? null) : null;
    if (stmt.kind !== "let" || place === null) refused.push(callee);
    else {
      parts.push({ local: stmt.local, place, stmt });
      makers.set(stmt.local, callee);
    }
  }
  if (refused.length > 0) return refused;
  const { locals } = body.fn;
  for (const { local } of parts) setBinding(body.fn, local, "ref");
  const flow = new Flow(cx, body, effects, parts);
  const isRefused = flow.conflicts().length > 0 || readsHanded(cx, body, flow).length > 0;
  for (const { local } of parts) locals.get(local).binding = "value";
  // A result also keeps the references its argument was reached through in use.
  return isRefused ? [...makers.values()] : [];
}

/** The storage the result of the call points into, when the callee returns such a reference. */
function sourceOf(cx: OwnershipContext, callee: FnId, args: readonly Operand[], target: RetRef | null): Place | null {
  if (target === null) return null;
  const { params, ret } = cx.program.fns.get(callee);
  if (target.kind === "cap") return { base: { kind: "cap", cap: target.cap }, proj: [], ty: ret };
  const arg = args[params.indexOf(target.local)];
  return arg?.kind === "borrow" ? arg.place : null;
}

/** The locals of a body in the phase "owned" that hold a reference a call has returned. */
export function returnedParts(cx: OwnershipContext, { block }: Body): readonly PartOf[] {
  return statements(block).flatMap((stmt) => {
    if (stmt.kind !== "let" || stmt.value?.kind !== "call") return [];
    const place = sourceOf(cx, stmt.value.fn, stmt.value.args, cx.program.fns.get(stmt.value.fn).retRef);
    return place === null ? [] : [{ local: stmt.local, place, stmt }];
  });
}

/** The locals that are moved from, written or lent for writing, except by a `return` that hands a reference on. */
function usedUp({ fn, block }: Body, handedOn: ReadonlySet<MirStmt>): ReadonlySet<MirLocalId> {
  const used = new Set<MirLocalId>();
  forEachStmt(block, (stmt) => {
    if (handedOn.has(stmt)) return;
    forEachPlace(stmt, fn, ({ base }, access) => {
      const inspects = access === "read" || access === "borrow";
      if (base.kind === "local" && !inspects) used.add(base.local);
    });
  });
  return used;
}

/** The reasons for a copy out of a value local do not hold for a local that has become a reference. */
export function copyFromReferences(cx: OwnershipContext, body: Body): void {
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
