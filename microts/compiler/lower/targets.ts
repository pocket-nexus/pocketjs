/**
 * Operations on the locations a program names (`binding.ts`). A location that a key or the
 * member of a union selects at run time has no place in MIR: `withTarget` makes the test and
 * runs the use once per location.
 */

import { op, proj, rv } from "../mir/construct.ts";
import type { Operand, Place, Projection } from "../mir/nodes.ts";
import { operandType } from "../mir/place.ts";
import { assert, bug, unreachable } from "../support/assert.ts";
import type { EnumId, TyId } from "../support/ids.ts";
import { expectKind } from "../types/ty.ts";
import { type Arg, type OptionalTarget, type PlaceRef, type Target, target, type TargetStep } from "./binding.ts";
import type { FnCx } from "./context.ts";

// ------------------------------------------------------------------------------------
// Projections
// ------------------------------------------------------------------------------------

/** The location below `at`. An index operand is a constant or an unprojected local. */
export function projectTarget(cx: FnCx, at: Target, ...projections: readonly Projection[]): Target {
  if (at.steps.length === 0) return target(cx.f.project(at.base, ...projections));
  return withSteps(cx, at, projections.map((step): TargetStep => ({ kind: "proj", proj: step })));
}

/** The location inside the newtype. One over a type with functions has the form of its base. */
export function insideNewtype(cx: FnCx, at: Target): Target {
  return cx.shared.types.get(at.ty).kind === "newtype" ? projectTarget(cx, at, proj.inner) : at;
}

/** The location inside every newtype around it. */
export function insideNewtypes(cx: FnCx, at: Target): Target {
  return cx.shared.types.get(at.ty).kind === "newtype" ? insideNewtypes(cx, projectTarget(cx, at, proj.inner)) : at;
}

/** The property of the object at `at` that the enum value `key` names. */
export function keyedTarget(cx: FnCx, at: Target, key: Operand): Target {
  const { def } = expectKind(cx.shared.types.get(operandType(key)), "enum");
  const atom = cx.atom(key, "key");
  const only = onlyVariant(cx, atom, def);
  if (only !== null) return projectTarget(cx, at, proj.field(propertyOf(cx, def, only)));
  return withSteps(cx, at, [{ kind: "key", key: atom, def }]);
}

/** The property `name` of the union at `at`, which each of `members` declares at one type. */
export function memberTarget(cx: FnCx, at: Target, name: string, members: readonly string[]): Target {
  const [only, other] = members;
  if (only === undefined) return bug(`no member of a union has the property "${name}"`);
  return other === undefined ? projectTarget(cx, at, proj.variant(only), proj.field(name)) : withSteps(cx, at, [{ kind: "member", name, members }]);
}

function withSteps(cx: FnCx, at: Target, added: readonly TargetStep[]): Target {
  const steps = [...at.steps, ...added];
  // Every location a selection can give has one type, so the first one gives the type of all.
  const place = cx.f.project(at.base, ...steps.flatMap((step) => selections(cx, step)[0] ?? bug("a selection without a location")));
  return { kind: "target", base: at.base, steps, ty: place.ty };
}

/** The projections of each location a step can select, in the order of the variants of its key or of its members. */
function selections(cx: FnCx, step: TargetStep): readonly (readonly Projection[])[] {
  switch (step.kind) {
    case "proj":
      return [[step.proj]];
    case "key":
      return cx.shared.types.enumDef(step.def).variants.map((_, variant) => [proj.field(propertyOf(cx, step.def, variant))]);
    case "member":
      return step.members.map((member) => [proj.variant(member), proj.field(step.name)]);
    case "noted":
      return [[]];
    default:
      return unreachable(step, "step");
  }
}

/** Runs `use` on the place of a location: once, or in one arm per location for each run-time selection. */
export function withTarget(cx: FnCx, { base, steps }: Target, use: (place: Place) => void): void {
  const at = steps.findIndex((step) => step.kind !== "proj" && step.kind !== "noted");
  const place = (at < 0 ? steps : steps.slice(0, at)).reduce((from, step) => plainStep(cx, from, step), base);
  const step = steps[at];
  if (step === undefined || step.kind === "proj" || step.kind === "noted") return use(place);
  const rest = steps.slice(at + 1);
  const bodies = selections(cx, step).map((selected) => () => {
    const next = cx.f.project(place, ...selected);
    withTarget(cx, { kind: "target", base: next, steps: rest, ty: next.ty }, use);
  });
  if (step.kind === "key") {
    const { key } = step;
    if (key.kind === "const") return bug("a constant key selects its property when the target is made");
    const arms = bodies.map((body, variant) => ({ pattern: { kind: "const" as const, values: [{ kind: "enum" as const, variant }] }, body }));
    return cx.f.match(key.place, arms, { exhaustive: true });
  }
  const arms = bodies.map((body, i) => ({ pattern: { kind: "variant" as const, name: step.members[i] ?? bug("a location without a member") }, body }));
  const isEvery = arms.length === cx.shared.types.unionDef(expectKind(cx.shared.types.get(place.ty), "union").def).variants.length;
  // The narrowing that gave the property has excluded the other members.
  cx.f.match(place, isEvery ? arms : [...arms, { pattern: { kind: "default" as const }, body: () => cx.f.trap("unreachable") }], { exhaustive: true });
}

/** The place behind a step that selects nothing at run time. */
function plainStep(cx: FnCx, from: Place, step: TargetStep): Place {
  if (step.kind === "noted") return { ...from, of: { note: step.note, depth: from.proj.length } };
  return cx.f.project(from, ...(selections(cx, step)[0] ?? []));
}

/** The variant of a key that is known without a test. */
function onlyVariant(cx: FnCx, key: Operand, def: EnumId): number | null {
  if (key.kind === "const") return key.value.kind === "enum" ? key.value.variant : bug("a key is an enum value");
  return cx.shared.types.enumDef(def).variants.length === 1 ? 0 : null;
}

/** The property a variant names. A number names the property its text form names. */
function propertyOf(cx: FnCx, def: EnumId, variant: number): string {
  const value = cx.shared.types.enumDef(def).variants[variant];
  return value === undefined ? bug(`an enum has no variant ${variant}`) : String(value);
}

// ------------------------------------------------------------------------------------
// Values
// ------------------------------------------------------------------------------------

/** The value a location holds. Without a run-time key this is the place itself, so nothing is copied here. */
export function readTarget(cx: FnCx, from: Target): Operand {
  if (from.steps.length === 0) return op.read(from.base);
  const value = cx.slot(from.ty);
  withTarget(cx, from, (place) => cx.f.assign(value, rv.use(op.read(place))));
  return op.read(value);
}

/** The value of a place expression or an argument. An optional location gives an option that holds the payload's value. */
export function valueOf(cx: FnCx, from: Arg): Operand {
  switch (from.kind) {
    case "operand":
      return from.operand;
    case "target":
      return readTarget(cx, from);
    case "optional": {
      const { ty } = from;
      const known = knownPresence(from);
      if (known !== null) return known ? cx.temp(ty, rv.some(ty, readTarget(cx, from.payload))) : op.none(ty);
      const value = cx.slot(ty);
      cx.f.if_(
        from.present,
        () => cx.f.assign(value, rv.some(ty, readTarget(cx, from.payload))),
        () => cx.f.assign(value, rv.use(op.none(ty))),
      );
      return op.read(value);
    }
    default:
      return unreachable(from, "argument");
  }
}

/** Whether an optional location is present, where that is known without a test. */
export function knownPresence({ present }: OptionalTarget): boolean | null {
  return present.kind === "const" && present.value.kind === "bool" ? present.value.value : null;
}

/** The location of an argument. A constant gets a local, so that a callee can write through it. */
export function refOf(cx: FnCx, from: Arg): PlaceRef {
  if (from.kind !== "operand") return from;
  const { operand } = from;
  if (operand.kind === "const") return target(cx.f.local(cx.f.let(operand.ty, rv.use(operand))));
  return target(operand.place);
}

/**
 * An optional location for a value of option type: the presence is tested once, here.
 * The payload of the storage is the payload of the result.
 */
export function optionalOf(cx: FnCx, from: PlaceRef): OptionalTarget {
  if (from.kind === "optional") return from;
  assert(cx.shared.types.get(from.ty).kind === "option", "an optional location is made from a value of option type");
  const present = cx.slot(cx.shared.types.bool, "present");
  withTarget(cx, from, (place) =>
    cx.f.match(
      place,
      [
        { pattern: { kind: "some" }, body: () => cx.f.assign(present, rv.use(cx.f.bool(true))) },
        { pattern: { kind: "none" }, body: () => cx.f.assign(present, rv.use(cx.f.bool(false))) },
      ],
      { exhaustive: true },
    ),
  );
  return { kind: "optional", ty: from.ty, present: op.read(present), payload: projectTarget(cx, from, proj.some), stored: false };
}
