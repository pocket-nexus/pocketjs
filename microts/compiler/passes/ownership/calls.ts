/**
 * The references among the operands of one call, which Rust keeps in use together while
 * the call runs, next to the capabilities the call hands on.
 *
 * A reference into a capability the callee uses in a conflicting way goes away: the
 * callee is specialised for the place. Of two operands that overlap, the callee receives
 * the parts it uses where those are apart, and a value is copied before the call. Else the
 * callee is specialised for both places and receives what is around them: the two can be one
 * object, an object and a part of it, or elements at positions the program computes. Two
 * references that are distinct parts of something Rust does not take apart are derived from
 * one reference to it, or one part is outside its storage during the call.
 *
 * A callee that names two such elements itself cannot move a value from one to the other, for
 * they can be one. A program in which it would is rejected by the alias analysis unless the
 * positions always differ, so there the call is behind a check of that, and the two are apart.
 */

import type { MirLocalId } from "../../support/ids.ts";
import { op, rv } from "../../mir/construct.ts";
import { containsPlace } from "../../mir/dataflow-places.ts";
import type { MirStmt, Operand, Place, Rvalue } from "../../mir/nodes.ts";
import { placesOverlap } from "../../mir/place.ts";
import { rvalueOf } from "../../mir/visit.ts";
import { handedCaps } from "./access.ts";
import type { Storage } from "./alias.ts";
import { type Body, localPlace, type OwnershipContext } from "./context.ts";
import { Edits, type Let, letRef, letValue, pinned, statements } from "./edit.ts";
import type { Flow } from "./flow.ts";
import type { Flows } from "./flows.ts";
import { loopOverPositions, sortOutside } from "./loops.ts";
import { partOf, type Projector, withParts } from "./project.ts";
import { includesPairs, type PositionPair, positionPairs, trapWhereSame } from "./positions.ts";
import { areVariants, sharedSteps } from "./place-parts.ts";
import { AROUND, type Named, selectors, type Specialiser } from "./specialise.ts";
import { mapUses, type Role, usesOf } from "./uses.ts";

/** An operand that is a reference while the call runs. */
interface Lent {
  readonly index: number;
  readonly place: Place;
  readonly storage: Storage;
  readonly exclusive: boolean;
}

/**
 * What holds for the calls of one body from one run of this part to the next: references.ts
 * runs in between. A reference operands were derived from goes there when something else the
 * call needs is in its way. The call gets no second one: the same would happen to it.
 */
export class Separations {
  /** The calls whose operands are derived from the reference. */
  readonly derived = new Map<MirLocalId, MirStmt>();
  readonly refused = new Set<MirStmt>();
  /** Pairs of positions that are not all one position where the call is. */
  readonly differing = new Map<MirStmt, (readonly PositionPair[])[]>();

  update({ layout }: Flow): void {
    for (const [local, stmt] of this.derived) {
      if (layout.declarationOf(local) !== undefined) continue;
      this.derived.delete(local);
      this.refused.add(stmt);
    }
  }
}

export function separateArguments(cx: OwnershipContext, body: Body, flows: Flows, known: Separations, specialiser: Specialiser, projector: Projector): void {
  known.update(flows.now);
  const separation = new Separation(cx, body, flows, known, specialiser, projector);
  let changed = false;
  for (const stmt of statements(body.block)) {
    const value = rvalueOf(stmt);
    // Every step resolves one conflict and makes none of the same call.
    if (value?.kind !== "call" && value?.kind !== "rt") continue;
    for (let at = stmt; separation.step(at); at = separation.callOf(at)) changed = true;
  }
  separation.edits.apply(body.block);
  if (changed) flows.changed();
}

/**
 * The steps ask which places the references name and which places overlap. That stays as it is
 * when a step adds locals and changes the operands of a call.
 */
class Separation {
  readonly edits = new Edits();
  private readonly moved = new Map<MirStmt, MirStmt>();
  /** The copies that keep an operand apart from what its call writes. */
  readonly copies: { call: MirStmt; readonly copy: Let; readonly place: Place }[] = [];
  flow: Flow;

  constructor(
    readonly cx: OwnershipContext,
    readonly body: Body,
    private readonly flows: Flows,
    readonly known: Separations,
    readonly specialiser: Specialiser,
    readonly projector: Projector,
  ) {
    this.flow = flows.now;
  }

  /** The statement that has the call of the one given: an assignment can give its call to another statement. */
  callOf(stmt: MirStmt): MirStmt {
    return this.moved.get(stmt) ?? stmt;
  }

  /** An assignment gives its call to a statement before it. What is known about the call stays. */
  move(from: MirStmt, to: MirStmt): void {
    this.moved.set(from, to);
    for (const copy of this.copies) if (copy.call === from) copy.call = to;
    const { derived, refused, differing } = this.known;
    for (const [local, call] of derived) if (call === from) derived.set(local, to);
    if (refused.has(from)) refused.add(to);
    const pairs = differing.get(from);
    if (pairs !== undefined) differing.set(to, pairs);
  }

  /** False when nothing is in the way of the call. */
  step(stmt: MirStmt): boolean {
    return separateOne(this, stmt);
  }

  differ(stmt: MirStmt, pairs: readonly PositionPair[]): void {
    const { differing } = this.known;
    const known = differing.get(stmt);
    if (known === undefined) differing.set(stmt, [pairs]);
    else known.push(pairs);
  }

  /** The two share nothing once the statement has its operands. */
  areApart(stmt: MirStmt, { storage: a }: Part, { storage: b }: Part): boolean {
    const met = this.flow.aliases.meet(a, b);
    if (met === null || !this.flow.overlap(a, b) || areVariants(...met)) return true;
    const pairs = positionPairs(...met);
    return this.known.differing.get(stmt)?.some((known) => includesPairs(pairs, known)) === true;
  }

  /** A loop around the call has another form. */
  reload(): void {
    this.edits.apply(this.body.block);
    this.flows.changed();
    this.flow = this.flows.now;
  }
}

function separateOne(separation: Separation, stmt: MirStmt): boolean {
  const { cx, flow, edits } = separation;
  const { fn } = flow.body;
  const lent = usesOf(cx, fn, stmt).flatMap(({ operand, role, index }): Lent[] => {
    if (operand.kind === "const" || (role !== "inspect" && role !== "mut")) return [];
    return [{ index, place: operand.place, storage: flow.aliases.resolve(operand.place), exclusive: role === "mut" }];
  });
  const caps = handedCaps(cx.program, stmt);
  const handed = lent.find(({ storage: { place }, exclusive }) =>
    caps.some(({ cap, mode }) => place.base.kind === "cap" && place.base.cap === cap && (exclusive || mode === "exclusive")),
  );
  if (handed !== undefined) return moveIntoCallee(separation, stmt, handed);
  const written = lent.filter(({ exclusive }) => exclusive);
  for (const arg of lent) {
    const isWritten = (local: MirLocalId) => written.some(({ storage }) => flow.clash(storage, flow.aliases.resolve(localPlace(fn, local))));
    const { before, place } = pinned(fn, arg.place, isWritten, stmt.span);
    if (before.length === 0) continue;
    passInstead(cx, flow.body, stmt, new Map([[arg.index, op.read(place)]]));
    edits.insertBefore(stmt, ...before);
    return true;
  }
  const pairs = lent.flatMap((a, i) => lent.slice(i + 1).flatMap((b): [Lent, Lent][] => ((a.exclusive || b.exclusive) && flow.clash(a.storage, b.storage) ? [[a, b]] : [])));
  // What is derived from one reference stays so: the operands that need another way go first.
  const shared = pairs.find(([a, b]) => !separation.areApart(stmt, a, b));
  if (shared !== undefined) return separateShared(separation, stmt, ...shared);
  const stuck = pairs.find(([a, b]) => commonPart(flow, a, b) === null || separation.known.refused.has(stmt));
  if (stuck !== undefined) return separateParts(separation, stmt, ...stuck);
  const [parts] = pairs;
  if (parts === undefined) return false;
  deriveFrom(separation, stmt, commonPart(flow, ...parts) ?? cx.fail("two operands of a call have nothing around them", fn, stmt));
  return true;
}

function moveIntoCallee(separation: Separation, stmt: MirStmt, arg: Lent): boolean {
  const { cx, flow, specialiser } = separation;
  const { body } = flow;
  const { place } = arg.storage;
  if (countPositions(separation, place)) return true;

  const value = rvalueOf(stmt);
  if (value?.kind !== "call") return cx.fail("a runtime operation is lent a part of a capability it uses", body.fn, stmt);
  const callee = specialiser.request({ callee: value.fn, named: [{ param: arg.index, place }], around: null, from: body.fn.id });
  if (callee === null) {
    isolate(separation, stmt, arg);
    return true;
  }
  setCall(stmt, rv.call(callee, [...value.args.filter((_, i) => i !== arg.index), ...selecting(body, place)]));
  return true;
}

/** The place names the element a loop is at. Afterwards the loop counts, and a local has the position. */
function countPositions(separation: Separation, place: Place): boolean {
  const { cx, edits, flow: { body, layout } } = separation;
  const loop = selectors(place).flatMap((local) => {
    const declaring = layout.declarationOf(local)?.stmt;
    return declaring !== undefined && declaresPosition(declaring, local) ? [declaring] : [];
  })[0];
  if (loop?.kind === "forEach") edits.replace(loop, loopOverPositions(cx, body, loop));
  if (loop?.kind === "sortBy") sortOutside(cx, body, loop, edits);
  if (loop !== undefined) separation.reload();
  return loop !== undefined;
}

/** The locals that select elements in the places, as operands. */
function selecting({ fn }: Body, ...places: readonly Place[]): readonly Operand[] {
  return selectors(...places).map((local) => op.read(localPlace(fn, local)));
}

type CallStmt = Extract<MirStmt, { readonly kind: "let" | "assign" | "eval" }>;

function isCallStmt(stmt: MirStmt): stmt is CallStmt {
  return stmt.kind === "let" || stmt.kind === "assign" || stmt.kind === "eval";
}

function setCall(stmt: MirStmt, value: Rvalue): void {
  if (isCallStmt(stmt)) stmt.value = value;
}

function declaresPosition(stmt: MirStmt, local: MirLocalId): boolean {
  return (stmt.kind === "forEach" && stmt.item === local) || (stmt.kind === "sortBy" && (stmt.a === local || stmt.b === local));
}

/** The two can share storage. */
function separateShared(separation: Separation, stmt: MirStmt, a: Lent, b: Lent): boolean {
  const { cx, flow } = separation;
  if (passParts(separation, stmt, a, b, (x, y) => separation.areApart(stmt, x, y) && canLend(separation, x, y))) return true;
  const value = [a, b].find(({ exclusive, index }) => !exclusive && denotesValue(cx, stmt, index));
  // A function for these places costs more than the copy of one string.
  if (value !== undefined && cx.allocations.of(value.place.ty) > 1 && passAround(separation, stmt, a, b, value)) return true;
  if (value !== undefined) copyBefore(separation, stmt, value);
  else if (!checkPositions(separation, stmt, a, b) && !passAround(separation, stmt, a, b) && !passOutside(separation, stmt, a, b)) return cx.fail("two operands of a call are references to one place, and one is written", flow.body.fn, stmt);
  return true;
}

/** The two are apart, and Rust has no reference it takes apart into them. */
function separateParts(separation: Separation, stmt: MirStmt, a: Lent, b: Lent): boolean {
  const { cx } = separation;
  const outside = [a, b].find((each) => canLeave(cx, each));
  if (outside !== undefined) isolate(separation, stmt, outside);
  // A value that cannot leave its place has parts that can. As the two are apart, one can also be a copy that is stored back.
  else if (!passParts(separation, stmt, a, b, (x, y) => canLend(separation, x, y)) && !passAround(separation, stmt, a, b)) isolate(separation, stmt, a.exclusive ? a : b);
  return true;
}

/** The positions in the two places always differ, for else the callee would store a value where it uses it under the other name. */
function checkPositions(separation: Separation, stmt: MirStmt, a: Lent, b: Lent): boolean {
  const { cx, edits, flow: { aliases, body }, projector } = separation;
  const value = rvalueOf(stmt);
  const met = aliases.meet(a.storage, b.storage);
  if (value?.kind !== "call" || met === null) return false;
  const pairs = positionPairs(...met);
  const depth = Math.min(...met.map(({ proj }) => proj.length));
  const [x, y] = met;
  if (pairs.length === 0 || !projector.storesInOther(value.fn, [a.index, b.index], [x.proj.slice(depth), y.proj.slice(depth)])) return false;
  for (const place of met) if (aliases.hasPosition(place)) return countPositions(separation, place);
  edits.insertBefore(stmt, ...trapWhereSame(cx, body.fn, pairs, stmt.span));
  separation.differ(stmt, pairs);
  return true;
}

type Part = Pick<Lent, "storage" | "place" | "exclusive">;

/** The two can be operands of one call, one of them outside of its storage if need be. */
function canLend({ cx, flow }: Separation, x: Part, y: Part): boolean {
  return !flow.clash(x.storage, y.storage) || commonPart(flow, x, y) !== null || canLeave(cx, x) || canLeave(cx, y);
}

/** The value can be in a local while the call writes it. */
function canLeave(cx: OwnershipContext, { exclusive, place: { ty } }: Part): boolean {
  return exclusive && (cx.copyable(ty) || cx.defaultable(ty));
}

/**
 * The callee receives what is around both places and names them itself. What it does is
 * right whether they are one place or two. Returns false when nothing around them can be
 * lent, or the callee would need a specialisation for each level of a recursion. The callee
 * sees the value of `kept` as it was when the call began. It is asked for only when it needs
 * no copy for that: it writes nothing it reads through this parameter.
 */
function passAround(separation: Separation, stmt: MirStmt, a: Lent, b: Lent, kept: Lent | null = null): boolean {
  const { cx, flow: { aliases, body }, specialiser } = separation;
  const { fn } = body;
  const value = rvalueOf(stmt);
  const met = aliases.meet(a.storage, b.storage);
  if (value?.kind !== "call" || met === null) return false;
  // A reference for reading alone does not reach what the callee writes.
  const { base } = met[0];
  const places = base.kind === "local" && fn.locals.get(base.local).binding === "ref" ? [a.storage.place, b.storage.place] : met;
  for (const place of places) if (aliases.hasPosition(place)) return countPositions(separation, place);

  const [x, y] = places;
  if (x === undefined || y === undefined) return false;
  const shared = sharedSteps(x, y);
  const around = x.proj.slice(0, shared);
  // A capability as a whole and the storage of a unit are no value.
  if (x.base.kind === "cap" && !around.some(({ kind }) => kind === "cell")) return false;
  const whole = cx.retype(fn, { ...x, proj: around });
  const named = [{ param: a.index, place: x }, { param: b.index, place: y }].map(({ param, place }): Named => ({ param, place: { base: { kind: "local", local: AROUND }, proj: place.proj.slice(shared), ty: place.ty } }));
  const request = { callee: value.fn, named, around: whole.ty, from: fn.id };
  if (kept !== null && !specialiser.lendsValue(request, kept.index)) return false;
  const callee = specialiser.request(request);
  if (callee === null) return false;
  const others = value.args.filter((_, i) => i !== a.index && i !== b.index);
  setCall(stmt, rv.call(callee, [...others, op.read(whole), ...selecting(body, ...named.map(({ place }) => place))]));
  return true;
}

/** One of the two is outside its storage while the callee has the other one, through which it writes nothing of it. */
function passOutside(separation: Separation, stmt: MirStmt, a: Lent, b: Lent): boolean {
  const { flow } = separation;
  const value = rvalueOf(stmt);
  const met = flow.aliases.meet(a.storage, b.storage);
  if (value?.kind !== "call" || met === null) return false;
  const [x, y] = met;
  for (const [arg, place, other, beside] of [[b, y, a, x], [a, x, b, y]] as const) {
    const use = arg.exclusive ? flow.lentTo({ place: beside, callee: value.fn, param: other.index }, place) : "writes";
    if (use === "writes") continue;
    isolate(separation, stmt, arg, use === "reads");
    return true;
  }
  return false;
}

/** The callee uses parts of the two operands that are apart: it receives the parts of the outer one in its place. */
function passParts({ flow, projector }: Separation, stmt: MirStmt, a: Lent, b: Lent, isApart: (x: Part, y: Part) => boolean): boolean {
  const value = rvalueOf(stmt);
  if (value?.kind !== "call" || !isCallStmt(stmt)) return false;
  const used = [a, b].map((arg) => ({ arg, parts: projector.parts(value.fn, arg.index) }));
  const [first, second] = used.map(({ arg, parts }): readonly Part[] => {
    return parts?.map((part) => ({ place: partOf(arg.place, part), storage: flow.aliases.resolve(partOf(arg.place, part)), exclusive: part.exclusive })) ?? [arg];
  });
  if (first === undefined || second === undefined) return false;
  if (first.some((x) => second.some((y) => (x.exclusive || y.exclusive) && !isApart(x, y)))) return false;
  const outer = used.filter(({ parts }) => parts !== null).toSorted((x, y) => x.arg.storage.place.proj.length - y.arg.storage.place.proj.length)[0];
  const projected = outer === undefined ? null : projector.request(value.fn, outer.arg.index, flow.body.fn.id);
  if (outer === undefined || projected === null) return false;
  stmt.value = rv.call(projected.fn, withParts(value.args, projected.split));
  return true;
}

/** The operand is the value the place has before the call, and not the place. */
function denotesValue(cx: OwnershipContext, stmt: MirStmt, index: number): boolean {
  const value = rvalueOf(stmt);
  if (value?.kind !== "call") return true;
  const param = cx.program.fns.get(value.fn).params[index];
  return param !== undefined && cx.isLentValue(value.fn, param);
}

function copyBefore({ cx, body, edits, copies }: Separation, stmt: MirStmt, { place, index }: Lent): void {
  const source = op.read(place);
  const held = letValue(body.fn, "before", place.ty, cx.copyable(place.ty) ? rv.use(source) : rv.clone(source, "call-overlap"), stmt.span);
  passInstead(cx, body, stmt, new Map([[index, op.read(localPlace(body.fn, held.local))]]));
  copies.push({ call: stmt, copy: held, place });
  edits.insertBefore(stmt, held);
}

/** The innermost place around both operands that Rust can lend as a whole and take apart into the two. */
function commonPart({ aliases }: Flow, a: Part, b: Part): Place | null {
  const met = aliases.meet(a.storage, b.storage);
  if (met === null || met.some((place) => aliases.hasPosition(place))) return null;
  const [x, y] = met;
  const shared = sharedSteps(x, y);
  // The parts are apart in Rust from their first step on.
  const apart = [x, y].every(({ proj }) => proj[shared]?.kind === "field" || proj[shared]?.kind === "tupleField");
  return apart && !placesOverlap(x, y) ? { ...x, proj: x.proj.slice(0, shared) } : null;
}

/**
 * All operands below the place are derived from one reference to it: a second one would end
 * the first, and so would a use of the place by its own name. A value that is around the
 * place or beside it, where Rust does not tell the two apart, is read before the reference.
 */
function deriveFrom({ cx, body, edits, known, flow }: Separation, stmt: MirStmt, place: Place): void {
  const { fn } = body;
  const { aliases } = flow;
  const around = letRef(fn, "parts", cx.retype(fn, place), true, stmt.span);
  const derived = new Map<number, Operand>();
  const before: MirStmt[] = [];
  for (const { operand, role, index } of usesOf(cx, fn, stmt)) {
    if (operand.kind === "const") continue;
    const { ty } = operand.place;
    const storage = aliases.resolve(operand.place);
    const name = [...storage.below, storage.place].find((name) => containsPlace(place, name) && !aliases.hasPosition(name));
    if (name !== undefined) derived.set(index, op.read({ base: { kind: "local", local: around.local }, proj: name.proj.slice(place.proj.length), ty }));
    else if (takesValue(role) && flow.clash(storage, aliases.resolve(place))) {
      const held = letValue(fn, "before", ty, rv.use(operand), stmt.span);
      before.push(held);
      derived.set(index, op.read(localPlace(fn, held.local)));
    }
  }
  passInstead(cx, body, stmt, derived);
  aliases.declare(around);
  known.derived.set(around.local, stmt);
  edits.insertBefore(stmt, ...before, around);
}

/**
 * The value is outside its storage during the call, and back before the result is stored. A
 * callee that also reads the storage, as state or through another parameter (`isRead`), needs
 * a value there, so it gets a copy: what the callee writes through the one name it does not
 * read through the other.
 */
function isolate(separation: Separation, stmt: MirStmt, arg: Lent, isRead = false): void {
  const { cx, flow, edits, copies } = separation;
  const { body, aliases } = flow;
  const { fn } = body;
  const value = rvalueOf(stmt);
  const callee = value?.kind === "call" ? value.fn : null;
  if (callee !== null && flow.writesState(callee, arg.storage.place)) return cx.fail("a call writes a place through a parameter and as state", fn, stmt);
  const stays = isRead || !canLeave(cx, { ...arg, exclusive: true }) || (callee !== null && flow.stateOf(callee).touches.some((touched) => placesOverlap(touched, arg.storage.place)));
  const place = aliases.hasPosition(arg.storage.place) ? arg.place : arg.storage.place;
  const held = letValue(fn, "outside", place.ty, cx.copyable(place.ty) ? rv.use(op.read(place)) : stays ? rv.clone(op.read(place), isRead ? "call-overlap" : "borrowed-source") : rv.take(place), stmt.span);
  const local = localPlace(fn, held.local);
  // The storage is empty when the call starts, so the values other operands take from it come first.
  for (const { operand, role, index } of held.value.kind === "take" ? usesOf(cx, fn, stmt) : []) {
    if (operand.kind === "const" || !takesValue(role) || !flow.overlap(aliases.resolve(operand.place), arg.storage)) continue;
    const first = letValue(fn, "before", operand.place.ty, rv.use(operand), stmt.span);
    passInstead(cx, body, stmt, new Map([[index, op.read(localPlace(fn, first.local))]]));
    edits.insertBefore(stmt, first);
  }
  // The call does not write what a copy for it was made from any more. modes.ts says what the copy is for.
  for (const { call, copy, place: source } of copies) if (call === stmt && flow.overlap(aliases.resolve(source), arg.storage)) copy.value = rv.use(op.read(source));
  passInstead(cx, body, stmt, new Map([[arg.index, op.read(local)]]));
  const back: MirStmt = { kind: "assign", place, value: rv.use(op.read(local)), span: stmt.span };
  edits.insertBefore(stmt, held);
  if (stmt.kind !== "assign") return edits.insertAfter(stmt, back);
  // The target may be around or inside the place.
  const result = letValue(fn, "result", stmt.place.ty, stmt.value, stmt.span);
  stmt.value = rv.use(op.read(localPlace(fn, result.local)));
  edits.insertBefore(stmt, result, back);
  separation.move(stmt, result);
}

function takesValue(role: Role): boolean {
  return role === "copy" || role === "consume";
}

function passInstead(cx: OwnershipContext, { fn }: Body, stmt: MirStmt, operands: ReadonlyMap<number, Operand>): void {
  mapUses(cx, fn, stmt, ({ operand, index }) => operands.get(index) ?? operand);
}
