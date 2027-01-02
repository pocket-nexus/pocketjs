// The type several values have in common, and the conversions that would change a number.
import ts from "typescript";
import type { HirArrayExpr, HirExpr, HirObjectExpr } from "../../hir/nodes.ts";
import { findCoercion, findNarrowing } from "../../hir/verify-coerce.ts";
import type { TyId } from "../../support/ids.ts";
import { ABSENCES, admits, presentPart, withAbsences } from "../../types/absence.ts";
import type { FieldDef } from "../../types/defs.ts";
import type { TypeInterner } from "../../types/interner.ts";
import { isNumeric } from "../../types/ty.ts";
import { converts, retype } from "./coerce.ts";
import type { FnContext } from "./context.ts";
import { enumOf, literalsOf } from "./types-literal.ts";

/** A value to join, or only its type where it has no expression of its own, as an element of a spread array. */
export type Joined = HirExpr | { readonly ty: TyId };

/**
 * The type each of the values converts to, or null. `at` is the construct that joins them,
 * or the name of the function that returns them: the checker's type of it decides where no
 * value has the type itself.
 */
export function joinTypes(cx: FnContext, values: readonly Joined[], at: ts.Node): TyId | null {
  const { types } = cx;
  const present = values.filter((value) => value.ty !== types.never);
  if (present.length === 0) return types.never;
  const absences = ABSENCES.filter((absent) => present.some((value) => admits(types, value.ty, absent)));
  const some = present.filter((value) => presentPart(types, value.ty) !== types.never);
  if (some.length === 0) return withAbsences(types, types.never, absences);
  const candidates = [...new Set(some.map((value) => plain(types, value.ty)))];
  const joined = joinPresent(cx, candidates, some, at);
  return joined === null ? null : withAbsences(types, joined, absences);
}

function joinPresent(cx: FnContext, candidates: readonly TyId[], values: readonly Joined[], at: ts.Node): TyId | null {
  const { types } = cx;
  const [first] = candidates;
  if (first !== undefined && candidates.length === 1) return first;
  const object = joinLiteralForms(cx, values, at);
  if (object !== null) return object;
  const literals = candidates.map((ty) => literalsOf(types, ty));
  if (literals.every((values) => values !== null)) return enumOf(types, literals.flat());
  const fits = (value: Joined, to: TyId): boolean => {
    const from = plain(types, value.ty);
    return ("kind" in value && retype(cx, value, to) !== null) || converts(cx, from, to);
  };
  // Literal numbers ask for nothing, so the other values come first.
  const ordered = [...candidates].sort((a, b) => Number(isOnlyLiteral(types, values, a)) - Number(isOnlyLiteral(types, values, b)));
  for (const to of ordered) if (values.every((value) => fits(value, to))) return to;
  const decided = decidedType(cx, at);
  const isClosed = (value: Joined, to: TyId): boolean => fits(value, to) || findNarrowing(types, plain(types, value.ty), to) !== null;
  return decided !== null && values.every((value) => isClosed(value, decided)) ? decided : null;
}

/**
 * The type of object literals, formed property by property, and of array literals, formed
 * from all their elements. A property that only some of the literals have is optional. Null
 * when a value is anything else, or a property has no common type.
 */
function joinLiteralForms(cx: FnContext, values: readonly Joined[], at: ts.Node): TyId | null {
  const { types } = cx;
  const leaves = values.flatMap((value) => ("kind" in value ? literalsIn(value) : [null]));
  const objects = leaves.flatMap((leaf) => (leaf?.kind === "object" ? [fieldsOf(leaf)] : []));
  if (objects.length === leaves.length && objects.every((fields) => fields !== null)) {
    const names = [...new Set(objects.flatMap((fields) => [...fields.keys()]))];
    const fields: FieldDef[] = [];
    for (const name of names) {
      const present = objects.flatMap((own) => own.get(name) ?? []);
      const ty = joinTypes(cx, present, at);
      if (ty === null || ty === types.error) return null;
      fields.push({ name, ty, optional: present.length < objects.length, readonly: false });
    }
    return types.object(types.internShape(fields));
  }
  const items = leaves.flatMap((leaf) => (leaf?.kind === "array" && types.get(leaf.ty).kind === "array" ? [itemsOf(leaf)] : []));
  if (items.length < leaves.length || !items.every((own) => own !== null)) return null;
  const elem = joinTypes(cx, items.flat(), at);
  return elem === null || elem === types.error ? null : types.array(elem);
}

/** The values a choice has. Null for one that is no literal of an object or an array. */
function literalsIn(value: HirExpr): readonly (HirObjectExpr | HirArrayExpr | null)[] {
  if (value.kind === "cond") return [...literalsIn(value.then), ...literalsIn(value.else)];
  return [value.kind === "object" || value.kind === "array" ? value : null];
}

/** The values of the properties. Null for a literal with a spread, whose properties have types of their own. */
function fieldsOf({ parts }: HirObjectExpr): ReadonlyMap<string, HirExpr> | null {
  const fields = new Map<string, HirExpr>();
  for (const part of parts) {
    if (part.kind === "spread") return null;
    fields.set(part.name, part.value);
  }
  return fields;
}

function itemsOf({ parts }: HirArrayExpr): readonly HirExpr[] | null {
  return parts.every((part) => part.kind === "item") ? parts.map(({ value }) => value) : null;
}

/** The type the checker found, when it is complete. For the name of a function it is that of the result. */
function decidedType(cx: FnContext, at: ts.Node): TyId | null {
  const type = cx.tsType(at);
  const [signature] = ts.isIdentifier(at) ? type.getCallSignatures() : [];
  const decided = cx.inScope((lowering) => lowering.lowerDecided(signature === undefined ? type : signature.getReturnType()));
  return decided === null ? null : plain(cx.types, decided);
}

function isOnlyLiteral(types: TypeInterner, values: readonly Joined[], ty: TyId): boolean {
  return isNumeric(types.get(ty)) && values.every((value) => value.ty !== ty || ("kind" in value && value.kind === "literal"));
}

function plain(types: TypeInterner, ty: TyId): TyId {
  return types.get(ty).kind === "option" ? presentPart(types, ty) : ty;
}

/**
 * Whether a conversion between the types, or between parts of them, would turn a number of
 * one type into a number of another. An integer as a length, an angle or a time is the one
 * conversion of a number that is not written.
 */
export function changesNumber(types: TypeInterner, from: TyId, to: TyId): boolean {
  return new NumberChange(types).between(from, to);
}

class NumberChange {
  /** Pairs under comparison: a recursive type meets itself. */
  private readonly seen = new Map<TyId, Set<TyId>>();

  constructor(private readonly types: TypeInterner) {}

  between(from: TyId, to: TyId): boolean {
    if (from === to) return false;
    const targets = this.seen.get(from) ?? new Set();
    if (targets.has(to)) return false;
    this.seen.set(from, targets.add(to));
    const { types } = this;
    const a = types.get(from);
    const b = types.get(to);
    if (isNumeric(a) && isNumeric(b)) return true;
    if (b.kind === "option") return this.between(a.kind === "option" ? a.inner : from, b.inner);
    if (b.kind === "newtype" && a.kind !== "newtype") {
      const base = types.newtype(b.def).base;
      const isMeasure = a.kind === "int" || a.kind === "usize";
      return !(isMeasure && types.get(base).kind === "float") && this.between(from, base);
    }
    if (b.kind === "cap") return this.between(a.kind === "cap" ? a.inner : from, b.inner);
    if (a.kind === "object" && b.kind === "object") return this.fields(from, to);
    if (a.kind === "tuple" && b.kind === "tuple") return a.elems.some((elem, i) => this.between(elem, b.elems[i] ?? elem));
    if (b.kind === "union") {
      const members = a.kind === "union" ? types.unionDef(a.def).variants.map(({ shape }) => types.object(shape)) : a.kind === "object" ? [from] : [];
      const targets = types.unionDef(b.def).variants.map(({ shape }) => types.object(shape));
      return members.some((member) => {
        if (targets.includes(member)) return false;
        const fits = targets.map((target) => ({ converts: findCoercion(types, member, target) !== null, changes: this.fields(member, target) }));
        // A member that converts to none can have another reason: it is an instance of another class.
        return fits.some(({ changes }) => changes) && fits.every(({ converts, changes }) => !converts || changes);
      });
    }
    const source = types.elementType(from);
    const target = types.elementType(to);
    return source !== undefined && target !== undefined && this.between(source, target);
  }

  private fields(from: TyId, to: TyId): boolean {
    const { types } = this;
    const a = types.get(from);
    const b = types.get(to);
    if (a.kind !== "object" || b.kind !== "object") return false;
    return types.shape(b.shape).fields.some((field) => {
      const source = types.fieldOf(a.shape, field.name);
      return source !== undefined && this.between(this.plain(source.ty), this.plain(field.ty));
    });
  }

  private plain(ty: TyId): TyId {
    return plain(this.types, ty);
  }
}
