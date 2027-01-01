/**
 * The references among the operands of one call, which Rust keeps in use together while
 * the call runs, next to the capabilities the call hands on.
 *
 * A reference into a capability the callee uses in a conflicting way goes away: the
 * callee is specialised for the place. Of two operands that overlap, a value is copied
 * before the call; two references that are distinct parts of something Rust does not
 * take apart are derived from one reference to it, or one part is outside its storage
 * during the call.
 */

import type { MirLocalId } from "../../support/ids.ts";
import { op, rv } from "../../mir/construct.ts";
import { samePlace } from "../../mir/dataflow-places.ts";
import type { MirStmt, Operand, Place } from "../../mir/nodes.ts";
import { placesOverlap } from "../../mir/place.ts";
import { rvalueOf } from "../../mir/visit.ts";
import { handedCaps } from "./access.ts";
import type { Storage } from "./alias.ts";
import { type Body, localPlace, type OwnershipContext } from "./context.ts";
import { letRef, letValue, pinned, replaceStmt, statements } from "./edit.ts";
import type { CallEffects } from "./effects.ts";
import { Flow } from "./flow.ts";
import { loopOverPositions, sortOutside } from "./loops.ts";
import { selectors, type Specialiser } from "./specialise.ts";
import { mapUses, usesOf } from "./uses.ts";

/** An operand that is a reference while the call runs. */
interface Lent {
  readonly index: number;
  readonly place: Place;
  readonly storage: Storage;
  readonly exclusive: boolean;
}

export function separateArguments(cx: OwnershipContext, body: Body, effects: CallEffects, specialiser: Specialiser): void {
  let flow = new Flow(cx, body, effects);
  for (const stmt of statements(body.block)) {
    const value = rvalueOf(stmt);
    if (value?.kind !== "call" && value?.kind !== "rt") continue;
    // Every step resolves one conflict and makes none of the same call.
    while (separateOne(cx, flow, stmt, specialiser)) flow = new Flow(cx, body, effects);
  }
}

/** False when nothing is in the way of the call. */
function separateOne(cx: OwnershipContext, flow: Flow, stmt: MirStmt, specialiser: Specialiser): boolean {
  const { fn } = flow.body;
  const lent = usesOf(cx, fn, stmt).flatMap(({ operand, role, index }): Lent[] => {
    if (operand.kind === "const" || (role !== "inspect" && role !== "mut")) return [];
    return [{ index, place: operand.place, storage: flow.aliases.resolve(operand.place), exclusive: role === "mut" }];
  });
  const caps = handedCaps(cx.program, stmt);
  const handed = lent.find(({ storage: { place }, exclusive }) =>
    caps.some(({ cap, mode }) => place.base.kind === "cap" && place.base.cap === cap && (exclusive || mode === "exclusive")),
  );
  if (handed !== undefined) return moveIntoCallee(cx, flow, stmt, handed, specialiser);
  const written = lent.filter(({ exclusive }) => exclusive);
  for (const arg of lent) {
    const isWritten = (local: MirLocalId) => written.some(({ storage }) => flow.clash(storage, flow.aliases.resolve(localPlace(fn, local))));
    const { before, place } = pinned(fn, arg.place, isWritten, stmt.span);
    if (before.length === 0) continue;
    passInstead(cx, flow.body, stmt, new Map([[arg.index, op.read(place)]]));
    replaceStmt(flow.body.block, stmt, [...before, stmt]);
    return true;
  }
  for (const [i, a] of lent.entries()) {
    const b = lent.slice(i + 1).find((other) => (a.exclusive || other.exclusive) && flow.clash(a.storage, other.storage));
    if (b !== undefined) return separatePair(cx, flow, stmt, a, b);
  }
  return false;
}

function moveIntoCallee(cx: OwnershipContext, flow: Flow, stmt: MirStmt, arg: Lent, specialiser: Specialiser): boolean {
  const { body, aliases } = flow;
  const { place } = arg.storage;
  const loop = selectors(place).flatMap((local) => statements(body.block).filter((each) => declaresPosition(each, local)))[0];
  if (loop?.kind === "forEach") loopOverPositions(cx, body, loop);
  if (loop?.kind === "sortBy") sortOutside(cx, body, loop);
  if (loop !== undefined && aliases.hasPosition(place)) return true;

  const value = rvalueOf(stmt);
  if (value?.kind !== "call") return cx.fail("a runtime operation is lent a part of a capability it uses", body.fn, stmt);
  const callee = specialiser.request({ callee: value.fn, param: arg.index, place, from: body.fn.id });
  if (callee === null) {
    isolate(cx, flow, stmt, arg);
    return true;
  }
  const args = [...value.args.filter((_, i) => i !== arg.index), ...selectors(place).map((local) => op.read(localPlace(body.fn, local)))];
  if (stmt.kind === "let" || stmt.kind === "assign" || stmt.kind === "eval") stmt.value = rv.call(callee, args);
  return true;
}

function declaresPosition(stmt: MirStmt, local: MirLocalId): boolean {
  return (stmt.kind === "forEach" && stmt.item === local) || (stmt.kind === "sortBy" && (stmt.a === local || stmt.b === local));
}

function separatePair(cx: OwnershipContext, flow: Flow, stmt: MirStmt, a: Lent, b: Lent): boolean {
  if (flow.overlap(a.storage, b.storage)) {
    const value = [a, b].find(({ exclusive, index }) => !exclusive && denotesValue(cx, stmt, index));
    if (value === undefined) return cx.fail("two operands of a call are references to one place, and one is written", flow.body.fn, stmt);
    copyBefore(cx, flow.body, stmt, value);
    return true;
  }
  const around = commonPart(flow, a, b);
  if (around !== null) {
    deriveFrom(cx, flow.body, stmt, around, [a, b]);
    return true;
  }
  const outside = [a, b].find(({ exclusive, place }) => exclusive && cx.defaultable(place.ty));
  if (outside === undefined) return cx.fail("two operands of a call are parts of one array that cannot be lent together", flow.body.fn, stmt);
  isolate(cx, flow, stmt, outside);
  return true;
}

/** The operand is the value the place has before the call, and not the place. */
function denotesValue(cx: OwnershipContext, stmt: MirStmt, index: number): boolean {
  const value = rvalueOf(stmt);
  if (value?.kind !== "call") return true;
  const param = cx.program.fns.get(value.fn).params[index];
  return param !== undefined && cx.isLentValue(value.fn, param);
}

function copyBefore(cx: OwnershipContext, body: Body, stmt: MirStmt, { place, index }: Lent): void {
  const source = op.read(place);
  const held = letValue(body.fn, "before", place.ty, cx.copyable(place.ty) ? rv.use(source) : rv.clone(source, "call-overlap"), stmt.span);
  passInstead(cx, body, stmt, new Map([[index, op.read(localPlace(body.fn, held.local))]]));
  replaceStmt(body.block, stmt, [held, stmt]);
}

interface Around {
  readonly place: Place;
  /** The two operands below it. */
  readonly rests: readonly [Place["proj"], Place["proj"]];
}

/** The innermost place around both operands that Rust can lend as a whole and take apart into the two. */
function commonPart(flow: Flow, a: Lent, b: Lent): Around | null {
  const met = flow.aliases.meet(a.storage, b.storage);
  if (met === null || flow.aliases.hasPosition(met[0]) || flow.aliases.hasPosition(met[1])) return null;
  const [x, y] = met;
  let shared = 0;
  const prefix = (place: Place, length: number): Place => ({ ...place, proj: place.proj.slice(0, length) });
  while (shared < Math.min(x.proj.length, y.proj.length) && samePlace(prefix(x, shared + 1), prefix(y, shared + 1))) shared++;
  const rests = [x.proj.slice(shared), y.proj.slice(shared)] as const;
  const fields = rests.map((rest) => rest[0]?.kind);
  // The parts are apart in Rust from their first step on.
  const apart = fields.every((kind) => kind === "field" || kind === "tupleField");
  return apart && !placesOverlap(x, y) ? { place: prefix(x, shared), rests } : null;
}

function deriveFrom(cx: OwnershipContext, body: Body, stmt: MirStmt, { place, rests }: Around, [a, b]: readonly [Lent, Lent]): void {
  const { fn } = body;
  const around = letRef(fn, "parts", cx.retype(fn, place), true, stmt.span);
  const below = (proj: Place["proj"], { place: { ty } }: Lent) => op.read({ base: { kind: "local", local: around.local }, proj, ty });
  passInstead(cx, body, stmt, new Map([[a.index, below(rests[0], a)], [b.index, below(rests[1], b)]]));
  replaceStmt(body.block, stmt, [around, stmt]);
}

/** The value is outside its storage during the call, and back before the result is stored. */
function isolate(cx: OwnershipContext, flow: Flow, stmt: MirStmt, arg: Lent): void {
  const { body, aliases } = flow;
  const { fn } = body;
  const value = rvalueOf(stmt);
  const reached = value?.kind === "call" ? flow.stateOf(value.fn) : [];
  if (!cx.defaultable(arg.place.ty) || reached.some((place) => placesOverlap(place, arg.storage.place))) return cx.fail("a call is lent a place that it also reaches as state", fn, stmt);
  const place = aliases.hasPosition(arg.storage.place) ? arg.place : arg.storage.place;
  const held = letValue(fn, "outside", place.ty, rv.take(place), stmt.span);
  const local = localPlace(fn, held.local);
  passInstead(cx, body, stmt, new Map([[arg.index, op.read(local)]]));
  const back: MirStmt = { kind: "assign", place, value: rv.use(op.read(local)), span: stmt.span };
  if (stmt.kind !== "assign") return replaceStmt(body.block, stmt, [held, stmt, back]);
  // The target may be around or inside the place.
  const result = letValue(fn, "result", stmt.place.ty, stmt.value, stmt.span);
  stmt.value = rv.use(op.read(localPlace(fn, result.local)));
  replaceStmt(body.block, stmt, [held, result, back, stmt]);
}

function passInstead(cx: OwnershipContext, { fn }: Body, stmt: MirStmt, operands: ReadonlyMap<number, Operand>): void {
  mapUses(cx, fn, stmt, ({ operand, index }) => operands.get(index) ?? operand);
}
