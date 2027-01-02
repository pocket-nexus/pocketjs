/**
 * Objects that are built for their parts.
 *
 *   let n = make Named { name = read u.name }        let name = ref u.name
 *   let k = call size(read n)                        let k = call size.parts(read name)
 *
 * A program that hands an object to a function with a narrower type, or gives it a name of
 * such a type, makes an object of copies. Where nothing uses that object as a whole, each
 * part is a local of its own, and a part that would be a copy is a reference to what it was
 * copied from. A function that is lent the object gets an instance for the parts it uses:
 * see project.ts.
 *
 * No read can see a difference. The object is never written, so a read of a part finds what
 * the place held when the object was built, as long as nothing writes the place while the
 * object, or a reference into it, is in use. `Flow.isStable` asks that for the reads in the
 * body, and `Flow.keeps` for the time from there to a call that is lent the object. While the
 * callee runs, a parameter that is lent a value keeps what it had at the start: calls.ts sees
 * to that, as for any other argument. A parameter that names an object sees what is written
 * to it, so there the call itself may not write the place. A part that fails one of these
 * is a value as before.
 *
 * A function that is given the object takes parts of it without a copy. It is lent the parts
 * instead only where every one it uses is a reference: what it takes then is a copy of a part
 * of what the object would have been a copy of.
 *
 * An object whose parts all leave their places stays as it is: it makes no copy.
 */

import { bug } from "../../support/assert.ts";
import type { MirLocalId } from "../../support/ids.ts";
import { op, rv } from "../../mir/construct.ts";
import type { AggregateField, MirStmt, Place, Projection } from "../../mir/nodes.ts";
import { operandType } from "../../mir/place.ts";
import { forEachPlace, mapPlaces, rvalueOf } from "../../mir/visit.ts";
import { type Body, localPlace, newLocal, type OwnershipContext, rootLocal, setBinding } from "./context.ts";
import { Edits, type Let, letValue, pinned, statements, Substitution } from "./edit.ts";
import type { Flow } from "./flow.ts";
import type { Flows } from "./flows.ts";
import { mutatedLocals } from "./normalise.ts";
import { type Projector, withParts } from "./project.ts";
import { usesOf } from "./uses.ts";

/** An object that no statement needs as a whole. */
interface Built {
  readonly stmt: Let;
  readonly local: MirLocalId;
  readonly fields: readonly AggregateField[];
  /** By the position of the field, the places that keep the value the object gets a copy of. */
  readonly copied: ReadonlyMap<number, Place>;
  readonly calls: readonly Passed[];
}

/** A call the object is an argument of. */
interface Passed {
  readonly stmt: MirStmt;
  /** The position of the argument. */
  readonly index: number;
  /** For a function that is given the object, the positions of the fields it uses and that are no bitwise copies. Empty for one that is lent it. */
  readonly needed: readonly number[];
}

/** A part of an object as a local. */
interface Part {
  readonly stmt: Let;
  readonly local: MirLocalId;
  readonly place: Place;
}

/** The locals that stand for parts of an object. */
interface Named {
  readonly built: Built;
  readonly parts: ReadonlyMap<number, MirLocalId>;
}

export function splitObjects(cx: OwnershipContext, body: Body, flows: Flows, projector: Projector): void {
  const whole = new Set<MirStmt>();
  // Each round splits an object or finds that it stays whole.
  for (;;) {
    const found = builtIn(cx, body, flows.now, projector, whole);
    if (found.length === 0) return;
    splitAll(cx, body, flows, projector, found, whole);
  }
}

function splitAll(cx: OwnershipContext, body: Body, flows: Flows, projector: Projector, all: readonly Built[], whole: Set<MirStmt>): void {
  const { fn, block } = body;
  const mutated = mutatedLocals(cx, body);
  const edits = new Edits();
  const trials = all.map((built) => {
    const { span } = built.stmt;
    const parts = new Map<number, Part>();
    for (const [at, from] of built.copied) {
      const { before, place } = pinned(fn, from, (local) => mutated.has(local), span);
      const local = newLocal(fn, { name: nameOf(built, at), ty: place.ty, span, binding: "ref" });
      const stmt: Let = { kind: "let", local, value: rv.ref(place), span };
      edits.insertBefore(built.stmt, ...before, stmt);
      parts.set(at, { stmt, local, place });
    }
    return { built, parts };
  });
  edits.apply(block);
  nameParts(body, trials.map(({ built, parts }) => ({ built, parts: localsOf(parts) })));
  flows.changed();

  const flow = flows.now;
  const judged = trials.map((trial) => {
    const lent = new Set([...trial.parts].filter(([, part]) => keepsPart(cx, flow, trial.built, part)).map(([at]) => at));
    if (trial.built.calls.some(({ needed }) => needed.some((at) => !lent.has(at)))) lent.clear();
    return { ...trial, lent };
  });
  const unsplit = new Substitution();
  const named: Named[] = [];
  for (const { built, parts, lent } of judged) {
    const { stmt, local, fields, calls } = built;
    if (lent.size === 0) {
      whole.add(stmt);
      for (const [at, part] of parts) {
        unsplit.add(part.local, { ...localPlace(fn, local), proj: [stepTo(built, at)] });
        edits.replace(part.stmt, []);
      }
      continue;
    }
    for (const [at, part] of parts) {
      if (lent.has(at)) continue;
      part.stmt.value = rv.use(op.read(part.place));
      setBinding(fn, part.local, "value");
    }
    const locals = new Map(localsOf(parts));
    const others: MirStmt[] = [];
    for (const [at, { value }] of fields.entries()) {
      if (parts.has(at)) continue;
      const held = letValue(fn, nameOf(built, at), operandType(value), rv.use(value), stmt.span);
      locals.set(at, held.local);
      others.push(held);
    }
    edits.replace(stmt, others);
    for (const call of calls) lendParts(cx, body, call.stmt, local, projector);
    named.push({ built, parts: locals });
  }
  edits.apply(block);
  nameParts(body, named);
  unsplit.apply(fn, block);
  flows.changed();
}

function localsOf(parts: ReadonlyMap<number, Part>): ReadonlyMap<number, MirLocalId> {
  return new Map([...parts].map(([at, { local }]) => [at, local]));
}

/** The objects whose parts can be locals, and that hold a copy. None of them has a part of another one. */
function builtIn(cx: OwnershipContext, { fn, block }: Body, flow: Flow, projector: Projector, whole: ReadonlySet<MirStmt>): readonly Built[] {
  const found = new Map<MirLocalId, Built & { readonly calls: Passed[] }>();
  for (const stmt of statements(block)) {
    if (stmt.kind !== "let" || stmt.value?.kind !== "aggregate" || whole.has(stmt) || fn.locals.get(stmt.local).binding !== "value") continue;
    const { how, fields } = stmt.value;
    if (how.kind !== "struct" && how.kind !== "tuple") continue;
    const copied = new Map<number, Place>();
    for (const { operand, role, index } of usesOf(cx, fn, stmt)) {
      if (role === "consume" && operand.kind !== "const" && flow.give(operand.place, { kind: "after", stmt }, { index }) === null) copied.set(index, operand.place);
    }
    if (copied.size > 0) found.set(stmt.local, { stmt, local: stmt.local, fields, copied, calls: [] });
  }
  if (found.size === 0) return [];
  for (const stmt of statements(block)) {
    cx.work.count(1);
    for (const { storage, exclusive } of flow.accesses(stmt)) {
      const root = exclusive ? rootLocal(storage.place) : null;
      if (root !== null) found.delete(root);
    }
    const lent = new Map<MirLocalId, number>();
    const value = rvalueOf(stmt);
    if (value?.kind === "call") {
      for (const { operand, role, index } of usesOf(cx, fn, stmt)) {
        const local = operand.kind === "const" || operand.place.proj.length > 0 ? null : rootLocal(operand.place);
        const built = local === null ? undefined : found.get(local);
        const parts = built === undefined ? null : projector.parts(value.fn, index);
        if (local === null || built === undefined || parts === null || parts.some((part) => part.exclusive)) continue;
        const needed = role !== "consume" ? [] : parts.flatMap(({ place: { proj: [step], ty } }) => (step === undefined || cx.copyable(ty) ? [] : [positionOf(built, step)]));
        built.calls.push({ stmt, index, needed });
        lent.set(local, (lent.get(local) ?? 0) + 1);
      }
    }
    forEachPlace(stmt, fn, ({ base, proj }) => {
      if (base.kind !== "local" || proj.length > 0 || !found.has(base.local)) return;
      const open = lent.get(base.local) ?? 0;
      if (open === 0) found.delete(base.local);
      else lent.set(base.local, open - 1);
    });
  }
  const objects = [...found.values()];
  return objects.filter(({ copied }) => ![...copied.values()].some((place) => {
    const { place: { base }, via } = flow.aliases.resolve(place);
    return (base.kind === "local" && found.has(base.local)) || via.some((local) => found.has(local));
  }));
}

/** What the reference names stays what it is until the object is used for the last time. */
function keepsPart(cx: OwnershipContext, flow: Flow, { local, calls }: Built, part: Part): boolean {
  const from = flow.aliases.resolve(part.place);
  if (!flow.isStable(part.local) || !flow.keeps(from, local)) return false;
  return calls.every(({ stmt, index }) => {
    const value = rvalueOf(stmt);
    const param = value?.kind === "call" ? cx.program.fns.get(value.fn).params[index] : undefined;
    if (value?.kind !== "call" || param === undefined) return false;
    const isValue = cx.isLentValue(value.fn, param) || cx.program.fns.get(value.fn).locals.get(param).binding === "value";
    return isValue || !flow.mayWrite(stmt, from, false);
  });
}

/** The call gets the parts its callee uses in place of the object. */
function lendParts(cx: OwnershipContext, { fn }: Body, stmt: MirStmt, local: MirLocalId, projector: Projector): void {
  for (;;) {
    const value = rvalueOf(stmt);
    if (value?.kind !== "call" || (stmt.kind !== "let" && stmt.kind !== "assign" && stmt.kind !== "eval")) return;
    const at = value.args.findIndex((arg) => arg.kind !== "const" && arg.place.proj.length === 0 && rootLocal(arg.place) === local);
    if (at < 0) return;
    const projected = projector.request(value.fn, at, fn.id) ?? cx.fail("a function uses an object as a whole that is there in parts", fn, stmt);
    stmt.value = rv.call(projected.fn, withParts(value.args, projected.split));
  }
}

/** Every place in a part of one of the objects starts at the local for the part. */
function nameParts({ fn, block }: Body, named: readonly Named[]): void {
  const byLocal = new Map(named.map((each) => [each.built.local, each]));
  const rename = (place: Place): Place => {
    const local = rootLocal(place);
    const object = local === null ? undefined : byLocal.get(local);
    const [step, ...rest] = place.proj;
    if (object === undefined || step === undefined) return place;
    const part = object.parts.get(positionOf(object.built, step));
    return part === undefined ? place : { base: { kind: "local", local: part }, proj: rest, ty: place.ty };
  };
  for (const stmt of statements(block)) mapPlaces(stmt, fn, rename);
}

/** The field of a built object that is the first step of a place. */
function positionOf({ fields }: Built, step: Projection): number {
  const at = step.kind === "field" ? fields.findIndex(({ name }) => name === step.name) : step.kind === "tupleField" ? step.index : -1;
  return at < 0 || at >= fields.length ? bug("a built object has each field of its type") : at;
}

function stepTo({ fields }: Built, at: number): Projection {
  const name = fields[at]?.name ?? null;
  return name === null ? { kind: "tupleField", index: at } : { kind: "field", name };
}

function nameOf({ fields }: Built, at: number): string {
  return fields[at]?.name ?? "part";
}
