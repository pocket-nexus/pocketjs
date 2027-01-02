/**
 * How a function returns its result.
 *
 * A place function returns the indices of a place below one of its arguments or below a
 * module-level binding. The field names of the path are part of the analysis result, so
 * only what is known at run time is returned: one value per step "elem" (the index, `i32`)
 * and per step "keyed" (the key, an enum over every property of the object).
 *
 *   indices      always present    optional
 *   none         unit              bool
 *   one          the index         option of the index
 *   several      a tuple           option of the tuple
 *
 * The caller builds the place again from its argument and the indices. A call through a
 * closure class uses the value form instead, which reads the place and returns the value.
 */

import type { PlaceRoot, PlaceStep } from "../analysis/alias-facts.ts";
import { op, proj, rv } from "../mir/construct.ts";
import type { Operand, Place, Projection, Rvalue } from "../mir/nodes.ts";
import { operandType } from "../mir/place.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { DefId, TyId } from "../support/ids.ts";
import { expectKind } from "../types/ty.ts";
import { type PlaceRef, type Target, target, type TargetStep } from "./binding.ts";
import type { FnCx } from "./context.ts";
import type { Shared } from "./shared.ts";
import { noteResult } from "./notes.ts";
import { writtenAbi } from "./optional-params.ts";
import { membersWith } from "./place.ts";
import { insideNewtypes, keyedTarget, knownPresence, memberTarget, optionalOf, projectTarget } from "./targets.ts";

/** The place form of a result. */
export interface PlaceAbi {
  readonly kind: "place";
  readonly root: PlaceRoot;
  /** The root is a parameter that is passed as a flag and a payload: the steps start at the payload. */
  readonly flagged: boolean;
  readonly steps: readonly PlaceStep[];
  readonly optional: boolean;
  /** The type of each returned index, in the order of the steps. */
  readonly indices: readonly TyId[];
  /** The type of the returned value. */
  readonly ty: TyId;
}

export type ResultAbi = { readonly kind: "value"; readonly ty: TyId } | PlaceAbi;

/** "direct": a call of a known definition. "value": the function is a member of a closure class or an export. */
export type FnForm = "direct" | "value";

export function resultAbi(shared: Shared, def: DefId, form: FnForm): ResultAbi {
  const result = shared.alias.result(def);
  if (form === "value" || result.kind === "value") return { kind: "value", ty: shared.tys.result(def) };
  const { types: t } = shared;
  const { root, optional } = result;
  const { ty, flagged } = rootType(shared, def, root);
  const [first, ...below] = result.steps;
  const steps = flagged && first?.kind === "some" ? below : result.steps;
  const indices = indexTypes(shared, ty, steps);
  const [only] = indices;
  const packed = only === undefined ? null : indices.length === 1 ? only : t.tuple(indices);
  return { kind: "place", root, flagged, steps, optional, indices, ty: packed === null ? (optional ? t.bool : t.unit) : optional ? t.option(packed) : packed };
}

/** The type the steps start from. `flagged`: the parameter is passed as a presence flag and its payload. */
function rootType(shared: Shared, def: DefId, root: PlaceRoot): { readonly ty: TyId; readonly flagged: boolean } {
  const { tys, program, alias } = shared;
  if (root.kind === "global") return { ty: tys.global(root.def), flagged: false };
  const fn = program.defs.get(def);
  const param = fn.kind === "fn" ? fn.params[root.index] : undefined;
  if (param === undefined) return bug(`a place function has no parameter ${root.index}`);
  const ty = tys.local(param.local);
  const abi = alias.paramMode(def, root.index) === "mut" ? writtenAbi(shared, ty) : null;
  return abi?.kind === "optional" ? { ty: abi.payload, flagged: true } : { ty, flagged: false };
}

/** Walks the steps through the type of the root. */
function indexTypes(shared: Shared, root: TyId, steps: readonly PlaceStep[]): readonly TyId[] {
  const { types: t, tys } = shared;
  const indices: TyId[] = [];
  let at = root;
  for (const step of steps) {
    while (t.get(at).kind === "newtype") at = t.newtype(expectKind(t.get(at), "newtype").def).base;
    const ty = t.get(at);
    switch (step.kind) {
      case "field":
        at = (ty.kind === "union" ? membersWith(shared, at, step.name)[0]?.ty : t.fieldType(at, step.name)) ?? bug(`a returned place has no property ${step.name}`);
        break;
      case "tupleField":
        at = (ty.kind === "tuple" ? ty.elems[step.index] : t.elementType(at)) ?? bug(`a returned place has no element ${step.index}`);
        break;
      case "elem":
        indices.push(t.i32);
        at = t.elementType(at) ?? bug("a returned place has an element of a value that is no array");
        break;
      case "keyed": {
        const { declOrder } = t.shape(expectKind(ty, "object").shape);
        indices.push(t.enumOf(t.internEnum(declOrder)));
        at = t.fieldType(at, declOrder[0] ?? "") ?? bug("a key selects a property of an object without one");
        break;
      }
      case "some":
        at = expectKind(ty, "option").inner;
        break;
      case "variant":
        at = tys.memberOf(at, step.name).ty;
        break;
      default:
        return unreachable(step, "place step");
    }
  }
  return indices;
}

// ------------------------------------------------------------------------------------
// In the callee
// ------------------------------------------------------------------------------------

/** Returns from a place function. `ref` is what the returned expression names, null for an absent value. */
export function returnPlace(cx: FnCx, abi: PlaceAbi, ref: PlaceRef | null): void {
  const { f } = cx;
  if (ref === null) return returnAbsent(cx, abi);
  // A property of option type: the analysis counts the step to its payload, and the property can be absent.
  if (ref.kind === "target" && abi.optional && abi.steps.at(-1)?.kind === "some" && cx.shared.types.get(ref.ty).kind === "option") {
    return returnPlace(cx, abi, optionalOf(cx, ref));
  }
  if (ref.kind === "target") return returnPresent(cx, abi, ref);
  const known = knownPresence(ref);
  if (known !== null) return known ? returnPresent(cx, abi, ref.payload) : returnAbsent(cx, abi);
  if (!abi.optional) bug("a place function without an absent result returns an optional place");
  f.if_(
    ref.present,
    () => returnPresent(cx, abi, ref.payload),
    () => returnAbsent(cx, abi),
  );
}

function returnAbsent(cx: FnCx, abi: PlaceAbi): void {
  if (!abi.optional) bug("a place function without an absent result returns an absent value");
  cx.f.ret(abi.indices.length === 0 ? cx.f.bool(false) : op.none(abi.ty));
}

function returnPresent(cx: FnCx, abi: PlaceAbi, place: Target): void {
  const { f } = cx;
  const found = indicesOf(cx, abi, place);
  noteResult(cx, place);
  const [only] = found;
  if (only === undefined) return f.ret(abi.optional ? f.bool(true) : null);
  const t = cx.shared.types;
  const packed = abi.indices.length === 1 ? only : cx.temp(t.tuple(abi.indices), tupleOf(t.get(t.tuple(abi.indices)).kind, t.tuple(abi.indices), found));
  f.ret(abi.optional ? cx.temp(abi.ty, rv.some(abi.ty, packed)) : packed);
}

/** The run-time parts of a place, in the order of the steps of the convention. */
function indicesOf(cx: FnCx, abi: PlaceAbi, place: Target): readonly Operand[] {
  const path = pathOf(cx, place);
  const found: Operand[] = [];
  const next = (kind: string): TargetStep => path.shift() ?? bug(`a returned place ends before its step "${kind}"`);
  for (const step of abi.steps) {
    const at = next(step.kind);
    switch (step.kind) {
      case "elem":
        found.push(at.kind === "proj" && at.proj.kind === "index" ? asIndex(cx, at.proj.index) : mismatch(step, at));
        break;
      case "keyed":
        found.push(keyOf(cx, at, abi.indices[found.length] ?? bug("a key without a type")));
        break;
      case "tupleField":
        // A tuple of one element type is a fixed array.
        if (at.kind !== "proj" || (at.proj.kind !== "tupleField" && at.proj.kind !== "index")) mismatch(step, at);
        break;
      case "field":
        // Several members of a union declare the property.
        if (at.kind !== "member" && (at.kind !== "proj" || at.proj.kind !== "field")) mismatch(step, at);
        break;
      case "some":
      case "variant":
        if (at.kind !== "proj" || at.proj.kind !== step.kind) mismatch(step, at);
        break;
      default:
        return unreachable(step, "place step");
    }
  }
  if (path.length > 0) bug("a returned place has more steps than the analysis found");
  return found;
}

/** The steps from the root of a place, through the reference locals that name a part of it. */
function pathOf(cx: FnCx, place: Target): TargetStep[] {
  const steps: TargetStep[] = [...place.base.proj.map((step): TargetStep => ({ kind: "proj", proj: step })), ...place.steps];
  const { base } = place.base;
  const named = base.kind === "local" ? cx.aliasOf(base.local) : null;
  const all = named === null ? steps : [...pathOf(cx, named), ...steps];
  // The wrapper of a newtype is not a step of the source, and a note is none.
  return all.filter((step) => step.kind !== "noted" && (step.kind !== "proj" || step.proj.kind !== "inner"));
}

function asIndex(cx: FnCx, index: Operand): Operand {
  const { i32 } = cx.shared.types;
  return operandType(index) === i32 ? index : cx.temp(i32, rv.cast(index, i32));
}

/** The key as a value of the enum over every property. A property that the source names is a constant key. */
function keyOf(cx: FnCx, at: TargetStep, ty: TyId): Operand {
  const { types: t } = cx.shared;
  const { variants } = t.enumDef(expectKind(t.get(ty), "enum").def);
  const constant = (name: string) => op.enumVariant(variants.findIndex((variant) => variant === name), ty);
  if (at.kind === "proj") return at.proj.kind === "field" ? constant(at.proj.name) : bug("a key step is no property");
  if (at.kind !== "key") return bug("a key selects a property of an object and not of a union");
  if (operandType(at.key) === ty) return at.key;
  const names = t.enumDef(at.def).variants.map(String);
  const { key } = at;
  if (key.kind === "const") return bug("a constant key selects its property when the target is made");
  const wide = cx.slot(ty, "key");
  const arms = names.map((name, variant) => ({
    pattern: { kind: "const" as const, values: [{ kind: "enum" as const, variant }] },
    body: () => cx.f.assign(wide, rv.use(constant(name))),
  }));
  cx.f.match(key.place, arms, { exhaustive: true });
  return op.read(wide);
}

function mismatch(step: PlaceStep, at: TargetStep): never {
  return bug(`a returned place has the step "${at.kind === "proj" ? at.proj.kind : at.kind}" where the analysis found "${step.kind}"`);
}

/** Indices of one type make a fixed array: the interner has no tuple of equal types. */
function tupleOf(kind: string, ty: TyId, items: readonly Operand[]): Rvalue {
  return kind === "fixed" ? rv.fixed(ty, items) : rv.tuple(ty, items);
}

// ------------------------------------------------------------------------------------
// In the caller
// ------------------------------------------------------------------------------------

/**
 * The place a call of a place function denotes. `root` is the argument for the parameter
 * of the root, or the module-level binding; `returned` is the value of the call. The
 * indices are moved to locals here, so the place stays valid while the root does. `ty` is
 * the type of the call.
 */
export function placeOfCall(cx: FnCx, abi: PlaceAbi, root: PlaceRef, returned: Operand, ty: TyId): PlaceRef {
  const from = root.kind === "optional" ? root.payload : root;
  // The steps of a parameter that is passed as a value start at the option.
  const steps = root.kind === "optional" && !abi.flagged && abi.steps[0]?.kind === "some" ? abi.steps.slice(1) : abi.steps;
  if (!abi.optional) return follow(cx, from, steps, unpack(cx, abi, returned, (operand) => cx.atom(operand, "index")));
  const { f } = cx;
  const t = cx.shared.types;
  const present = cx.slot(t.bool, "present");
  if (abi.indices.length === 0) {
    f.assign(present, rv.use(returned));
    return { kind: "optional", ty, present: op.read(present), payload: follow(cx, from, steps, []), stored: false };
  }
  if (returned.kind === "const") return bug("the result of a place function is not a constant");
  const indices = abi.indices.map((ty) => cx.slot(ty, "index"));
  const some = op.read(f.project(returned.place, proj.some));
  f.match(
    returned.place,
    [
      {
        pattern: { kind: "some" },
        body: () => {
          f.assign(present, rv.use(f.bool(true)));
          unpack(cx, abi, some, (operand, i) => {
            f.assign(indices[i] ?? bug("an index without a local"), rv.use(operand));
            return operand;
          });
        },
      },
      {
        pattern: { kind: "none" },
        body: () => {
          f.assign(present, rv.use(f.bool(false)));
          // An index has a value on every path, also where no place uses it.
          for (const index of indices) f.assign(index, rv.rt("val.default", [], index.ty));
        },
      },
    ],
    { exhaustive: true },
  );
  return { kind: "optional", ty, present: op.read(present), payload: follow(cx, from, steps, indices.map(op.read)), stored: false };
}

function unpack(cx: FnCx, abi: PlaceAbi, packed: Operand, each: (operand: Operand, index: number) => Operand): readonly Operand[] {
  if (abi.indices.length === 0) return [];
  if (abi.indices.length === 1) return [each(packed, 0)];
  if (packed.kind === "const") return bug("the result of a place function is not a constant");
  const { place } = packed;
  return abi.indices.map((_, i) => each(op.read(element(cx, place, i)), i));
}

function element(cx: FnCx, tuple: Place, index: number): Place {
  return cx.f.project(tuple, elementStep(cx, tuple.ty, index));
}

function elementStep(cx: FnCx, tuple: TyId, index: number): Projection {
  return cx.shared.types.get(tuple).kind === "tuple" ? proj.tupleField(index) : proj.index(cx.f.i32(index));
}

function follow(cx: FnCx, root: Target, steps: readonly PlaceStep[], indices: readonly Operand[]): Target {
  const pending = [...indices];
  const index = () => pending.shift() ?? bug("a returned place has fewer indices than steps");
  let at = root;
  // The wrapper of a newtype is not a step of the source.
  for (const step of steps) at = followStep(cx, insideNewtypes(cx, at), step, index);
  return at;
}

function followStep(cx: FnCx, at: Target, step: PlaceStep, index: () => Operand): Target {
  switch (step.kind) {
    case "field":
      if (cx.shared.types.get(at.ty).kind !== "union") return projectTarget(cx, at, proj.field(step.name));
      return memberTarget(cx, at, step.name, membersWith(cx.shared, at.ty, step.name).map(({ name }) => name));
    case "tupleField":
      return projectTarget(cx, at, elementStep(cx, at.ty, step.index));
    case "elem":
      return projectTarget(cx, at, proj.index(index()));
    case "keyed":
      return keyedTarget(cx, at, index());
    case "some":
      return projectTarget(cx, at, proj.some);
    case "variant":
      return projectTarget(cx, at, proj.variant(cx.shared.tys.memberOf(at.ty, step.name).name));
    default:
      return unreachable(step, "place step");
  }
}

/** The target of a module-level binding that roots a returned place. */
export function globalTarget(cx: FnCx, def: DefId): Target {
  return target(cx.shared.state.global(cx.f, def));
}
