// The form a node of a generic function takes for concrete type arguments.
//
// The typing rules of HIR are stated per type, and a generic body is written against type
// parameters. For some arguments the node that is right for every `T` is not the node the
// rule asks for:
//
// - `option(T)` is `T` itself for an argument that contains `undefined`, so a conversion
//   between the two has nothing left to do; for `undefined` and `never` it is `undefined`;
// - a value of type `never` does not exist: the code that reads a part of it is not
//   reached, and the node that evaluates it stands for the whole expression;
// - a property read through the constraint of `T` has the type the argument gives it, and
//   the constraint's type follows by a conversion.
//
// Operations whose meaning depends on the argument (`===`, text formatting) are checked
// here for the argument, because the frontend admits them for a type parameter. Every
// expression returned has the type of the draft, or is an `error` after a diagnostic. A
// place or a conversion over an `error` is that `error`, so one mistake gives one report.

import { assert, bug, unreachable } from "../support/assert.ts";
import type { DiagCode } from "../support/codes.ts";
import type { DefId, TyId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import { absencesOf, admits, withAbsences } from "../types/absence.ts";
import type { LiteralValue } from "../types/keys.ts";
import { printTy } from "../types/print.ts";
import type { HirExprDraft } from "../hir/clone.ts";
import { type IntrinsicId, intrinsicInfo } from "../hir/intrinsics.ts";
import type { HirExpr, HirTemplatePart } from "../hir/nodes.ts";
import { findCoercion, findNarrowing } from "../hir/verify-coerce.ts";
import { isPlaceExpr } from "../hir/visit.ts";
import { absenceTest, type AbsenceContext, absent, absentAs, after, coalesced, literal, nullAt, withoutAbsence } from "./instantiate-absence.ts";

type DraftOf<K extends HirExpr["kind"]> = Extract<HirExprDraft, { readonly kind: K }>;

/** A program error that only some type arguments cause. */
export interface FormProblem {
  readonly code: DiagCode;
  readonly span: Span;
  readonly message: string;
  readonly help?: string;
}

/** What the instance under construction provides. */
export interface FormContext extends AbsenceContext {
  /** The constraint of a type parameter for the arguments of the instance. */
  constraint(param: DefId): TyId | null;
  /** Reports the program once per source expression and gives an `error` node. */
  reject(source: HirExpr, problem: FormProblem): HirExpr;
}

/**
 * The form of a node of a function without type parameters: it is the one its types ask for,
 * up to the absent values, which the frontend names.
 */
export function plainForm(cx: FormContext, draft: HirExprDraft, source: HirExpr): HirExpr {
  const { query } = cx;
  switch (draft.kind) {
    case "literal":
      return draft.value.kind === "null" ? nullAt(cx, draft.ty, draft.span) : cx.issue(draft);
    case "coerce":
      return draft.how === "some" ? converted(cx, draft.value, draft.ty, source) : cx.issue(draft);
    case "narrow":
      return draft.how === "some" ? narrowed(cx, draft) : cx.issue(draft);
    case "unary":
      return isAbsenceTest(draft) && draft.operand.kind !== "error" ? tested(cx, draft) : cx.issue(draft);
    case "logical":
      return draft.op === "coalesce" && query.is(draft.left.ty, "option") ? coalesced(cx, draft, (left) => converted(cx, left, draft.ty, source)) : cx.issue(draft);
    case "intrinsic":
      return cx.issue({ ...draft, typeArgs: [] });
    default:
      // No type argument and no absent value decides the form of another node.
      return cx.issue(draft);
  }
}

/** The expression for `draft`, whose parts and types are concrete. `source` is the generic node. */
export function concreteForm(cx: FormContext, draft: HirExprDraft, source: HirExpr): HirExpr {
  const { types } = cx.query;
  switch (draft.kind) {
    case "coerce":
      return converted(cx, draft.value, draft.ty, source);
    case "narrow":
      return narrowed(cx, draft);
    case "literal":
      if (draft.value.kind === "null") return nullAt(cx, draft.ty, draft.span);
      return draft.value.kind === "none" ? absent(cx, draft.ty, draft.span) : cx.issue(draft);
    case "unary":
      return isAbsenceTest(draft) && draft.operand.kind !== "error" ? tested(cx, draft) : cx.issue(draft);
    case "binary":
      return draft.op === "eq" || draft.op === "ne" ? equality(cx, draft, source) : cx.issue(draft);
    case "logical":
      if (draft.op !== "coalesce" || draft.left.kind === "error" || draft.right.kind === "error") return cx.issue(draft);
      if (draft.left.ty === types.never) return unreached(cx, [draft.left], draft.ty);
      return coalesced(cx, draft, (left) => converted(cx, left, draft.ty, source));
    case "field":
      assert(source.kind === "field", "the draft is a copy of its source");
      return fieldRead(cx, draft, source, source.object.ty);
    case "keyedField":
      assert(source.kind === "keyedField", "the draft is a copy of its source");
      return keyedRead(cx, draft, source, source.object.ty);
    case "tupleField":
    case "index":
      return draft.object.kind === "error" ? draft.object : cx.issue(draft);
    case "assign":
      return assignment(cx, draft, source);
    case "intrinsic":
      return intrinsic(cx, draft, source);
    case "template":
      return cx.issue({ ...draft, parts: draft.parts.map((part): HirTemplatePart => (part.kind === "text" ? part : { kind: "expr", value: displayed(cx, part.value, source) })) });

    // The typing rules of these hold for every type argument.
    case "enumLit":
    case "local":
    case "global":
    case "fnRef":
    case "lambda":
    case "cond":
    case "call":
    case "optChain":
    case "object":
    case "array":
    case "tuple":
    case "await":
    case "seq":
    case "error":
    case "task.frames":
    case "task.after":
    case "task.until":
    case "task.join":
    case "task.all":
    case "task.any":
    case "task.cancel":
    case "task.animate":
    case "task.jump":
    case "view.classLit":
    case "view.classList":
    case "view.createNodeRef":
    case "solid.createSignal":
    case "solid.setSignal":
    case "solid.createMemo":
    case "solid.createEffect":
    case "solid.on":
    case "solid.batch":
    case "solid.untrack":
    case "solid.onMount":
    case "solid.onCleanup":
    case "solid.createContext":
    case "solid.useContext":
    case "solid.children":
    case "solid.mergeProps":
    case "solid.splitProps":
    case "solid.createSelector":
    case "solid.element":
    case "solid.text":
    case "solid.insert":
    case "solid.cond":
    case "solid.fragment":
    case "solid.component":
    case "solid.show":
    case "solid.switch":
    case "solid.for":
    case "solid.provider":
    case "vue.ref":
    case "vue.refValue":
    case "vue.computed":
    case "vue.reactive":
    case "vue.reactiveValue":
    case "vue.toRef":
    case "vue.triggerRef":
    case "vue.watch":
    case "vue.watchEffect":
    case "vue.onWatcherCleanup":
    case "vue.provide":
    case "vue.inject":
    case "vue.nextTick":
    case "vue.lifecycle":
    case "vue.emit":
    case "vue.model":
    case "vue.hasSlot":
    case "vue.element":
    case "vue.text":
    case "vue.if":
    case "vue.for":
    case "vue.component":
    case "vue.slotOutlet":
    case "vue.fragment":
      return cx.issue(draft);
    default:
      return unreachable(draft, "HIR expression");
  }
}

// ------------------------------------------------------------------------------------
// Construction
// ------------------------------------------------------------------------------------


/** An expression of type `ty` that evaluates operands of which one does not complete. */
function unreached(cx: FormContext, operands: readonly HirExpr[], ty: TyId): HirExpr {
  const { never } = cx.query.types;
  const last = operands[operands.length - 1] ?? bug("an operand does not complete");
  const end = last.ty === never ? last : cx.issue({ kind: "narrow", ty: never, span: last.span, how: "never", proof: "flow", value: last });
  const value = ty === never ? end : cx.issue({ kind: "coerce", ty, span: last.span, how: "from-never", value: end });
  return operands.length === 1 ? value : after(cx, operands.slice(0, -1), value);
}

/** Whether the evaluation of a place stops at a value of type `never`. */
function neverCompletes(cx: FormContext, expr: HirExpr): boolean {
  if (expr.ty === cx.query.types.never) return true;
  switch (expr.kind) {
    case "coerce":
      return expr.how === "from-never";
    case "narrow":
    case "seq":
      return neverCompletes(cx, expr.value);
    case "field":
    case "keyedField":
    case "tupleField":
    case "index":
      return neverCompletes(cx, expr.object);
    default:
      // The remaining kinds are no step of a place.
      return false;
  }
}

// ------------------------------------------------------------------------------------
// Conversions
// ------------------------------------------------------------------------------------

/** `value` at the type `ty`. The kind of the conversion is that of the concrete types. */
function converted(cx: FormContext, value: HirExpr, ty: TyId, source: HirExpr): HirExpr {
  const { types } = cx.query;
  if (value.ty === ty || value.kind === "error") return value;
  const nothing = absentAs(cx, value, ty);
  if (nothing !== null) return nothing;
  const how = findCoercion(types, value.ty, ty);
  const inner = how === "some" ? cx.query.as(ty, "option")?.inner : undefined;
  // A value of `T` at `T | null | undefined` is lifted once per option.
  if (inner !== undefined && cx.query.is(inner, "option") && value.ty !== inner) return cx.issue({ kind: "coerce", ty, span: source.span, how: "some", value: converted(cx, value, inner, source) });
  if (how !== null) return cx.issue({ kind: "coerce", ty, span: source.span, how, value });
  return cx.reject(source, {
    code: "MT7041",
    span: source.span,
    message: `a value of type \`${printTy(types, value.ty)}\` is used as \`${printTy(types, ty)}\`, and no conversion between the two exists`,
  });
}

function narrowed(cx: FormContext, draft: DraftOf<"narrow">): HirExpr {
  const { types } = cx.query;
  const { value, ty } = draft;
  if (value.ty === ty || value.kind === "error") return value;
  if (value.ty === types.never) return unreached(cx, [value], ty);
  const how = findNarrowing(types, value.ty, ty) ?? bug(`no narrowing takes ${printTy(types, value.ty)} to ${printTy(types, ty)}`);
  return how === "some" ? withoutAbsence(cx, { ...draft, how }) : cx.issue({ ...draft, how });
}

function isAbsenceTest({ op }: DraftOf<"unary">): boolean {
  return op === "isSome" || op === "isNull" || op === "isUndefined";
}

function tested(cx: FormContext, draft: DraftOf<"unary">): HirExpr {
  return draft.operand.ty === cx.query.types.never ? unreached(cx, [draft.operand], draft.ty) : absenceTest(cx, draft);
}

// ------------------------------------------------------------------------------------
// Equality and text
// ------------------------------------------------------------------------------------

function equality(cx: FormContext, draft: DraftOf<"binary">, source: HirExpr): HirExpr {
  const { types } = cx.query;
  const { left, right, op, ty, span } = draft;
  if (left.kind === "error" || right.kind === "error") return cx.issue(draft);
  if (left.ty === types.never) return unreached(cx, [left, right], ty);
  if (left.ty === types.unit || left.ty === types.null) return after(cx, [left, right], literal(cx, { kind: "bool", value: op === "eq" }, ty, span));
  const plain = withoutCapacity(cx, left.ty);
  if (!cx.query.isComparable(plain)) return rejectIdentity(cx, source, left.ty);
  const at = (value: HirExpr): HirExpr => converted(cx, value, plain, source);
  return cx.issue({ ...draft, left: at(left), right: at(right) });
}

/** A capacity is no part of the value of a string: the comparison is that of the strings. */
function withoutCapacity(cx: FormContext, id: TyId): TyId {
  const { types } = cx.query;
  const ty = types.get(id);
  if (ty.kind === "option") return types.option(withoutCapacity(cx, ty.inner), ty.absent);
  return ty.kind === "cap" && ty.inner === types.str ? types.str : id;
}

function rejectIdentity(cx: FormContext, source: HirExpr, ty: TyId): HirExpr {
  return cx.reject(source, {
    code: "MT2040",
    span: source.span,
    message: `two values of type \`${printTy(cx.query.types, ty)}\` are compared by identity, which a native value does not have`,
    help: "compare a field that identifies the object, or the contents with `equals`",
  });
}

/** A value that is formatted as JavaScript's `String(value)` formats it. */
export function displayed(cx: FormContext, value: HirExpr, source: HirExpr): HirExpr {
  const { types } = cx.query;
  if (value.ty === types.never) return unreached(cx, [value], types.str);
  return value.kind === "error" || cx.query.isDisplayable(value.ty) ? value : rejectText(cx, source, value.span, value.ty);
}

function rejectText(cx: FormContext, source: HirExpr, span: Span, ty: TyId): HirExpr {
  return cx.reject(source, {
    code: "MT7042",
    span,
    message: `a value of type \`${printTy(cx.query.types, ty)}\` is converted to text, and the type has no text form`,
    help: "pass a function that gives the text, or constrain the type parameter",
  });
}

/** What an intrinsic asks of the elements of its first argument beyond their type. */
function elementRule(op: IntrinsicId, args: number): "identity" | "text" | null {
  if (op === "arr.includes" || op === "arr.indexOf" || op === "arr.lastIndexOf") return "identity";
  // Without a comparison function the elements are ordered by their text.
  if (op === "arr.join" || ((op === "arr.sort" || op === "arr.toSorted") && args === 1)) return "text";
  return null;
}

function intrinsic(cx: FormContext, draft: DraftOf<"intrinsic">, source: HirExpr): HirExpr {
  const { query } = cx;
  const { op, args, ty } = draft;
  for (const position of intrinsicInfo(op).mutates) {
    const target = args[position];
    if (target === undefined || isPlaceExpr(target)) continue;
    return neverCompletes(cx, target) ? unreached(cx, args, ty) : rejectTarget(cx, target, source);
  }
  const [list] = args;
  const elem = list === undefined ? null : query.element(list.ty);
  const rule = elementRule(op, args.length);
  if (elem !== null && rule !== null && elem !== query.types.never && elem !== query.types.unit && elem !== query.types.null) {
    if (rule === "identity" && !query.isComparable(withoutCapacity(cx, elem))) return rejectIdentity(cx, source, elem);
    if (rule === "text" && !query.isDisplayable(elem)) return rejectText(cx, source, source.span, elem);
  }
  // The types of the arguments and of the node hold what the type arguments said.
  return cx.issue({ ...draft, typeArgs: [] });
}

// ------------------------------------------------------------------------------------
// Properties of a value whose type is a parameter
// ------------------------------------------------------------------------------------

/** `owner` is the type of the object in the generic function. */
function fieldRead(cx: FormContext, draft: DraftOf<"field">, source: HirExpr, owner: TyId): HirExpr {
  const { query } = cx;
  const { types } = query;
  const { object, name, ty, span } = draft;
  if (object.kind === "error") return object;
  if (object.ty === types.never) return unreached(cx, [object], ty);
  if (!query.is(owner, "param")) return cx.issue(draft);

  const length = name === "length" ? lengthOf(cx, object, span) : null;
  if (length !== null) return converted(cx, length, ty, source);
  const actual = memberType(cx, object.ty, name);
  if (actual !== null) return converted(cx, actual === ty ? cx.issue(draft) : cx.issue({ ...draft, ty: actual }), ty, source);
  // The constraint declares the property optional and the argument does not have it.
  if (admits(types, ty, "undefined")) return after(cx, [object], absent(cx, ty, span));
  return cx.reject(source, { code: "MT7041", span, message: `\`${printTy(types, object.ty)}\` has no stored property \`${name}\` of one type` });
}

/** The `length` of a string, an array or a tuple, which is no property of a shape. */
function lengthOf(cx: FormContext, object: HirExpr, span: Span): HirExpr | null {
  const { types } = cx.query;
  const ty = types.get(cx.query.underlying(object.ty));
  const at = { ty: types.i32, span } as const;
  switch (ty.kind) {
    case "str":
      return cx.issue({ kind: "intrinsic", ...at, op: "str.length", typeArgs: [], args: [object] });
    case "array":
    case "fixed":
      return cx.issue({ kind: "intrinsic", ...at, op: "arr.length", typeArgs: [], args: [object] });
    case "tuple":
      return after(cx, [object], literal(cx, { kind: "int", value: BigInt(ty.elems.length) }, types.i32, span));
    default:
      // No other type has a length of its own.
      return null;
  }
}

/** The type a read of a property of an object or a union yields; null when it has none. */
function memberType(cx: FormContext, owner: TyId, name: string): TyId | null {
  const { query } = cx;
  const { types } = query;
  const union = query.unionDef(owner);
  if (union === null) return types.fieldType(owner, name) ?? null;

  const parts: TyId[] = [];
  for (const { shape } of union.variants) {
    const field = types.fieldOf(shape, name);
    if (field === undefined) return null;
    parts.push(types.valueType(field));
  }
  const options = parts.filter((part) => query.is(part, "option"));
  const inner = joined(cx, parts.map((part) => (query.is(part, "option") ? query.presentPart(part) : part)));
  return inner === null ? null : withAbsences(types, inner, options.flatMap((part) => absencesOf(types, part)));
}

/** One type for the values of several: their common type, or the closed set of all their literals. */
function joined(cx: FormContext, parts: readonly TyId[]): TyId | null {
  const { query } = cx;
  const { types } = query;
  const [first] = parts;
  if (first === undefined || parts.every((part) => part === first)) return first ?? null;
  const all = new Set<LiteralValue>();
  for (const part of parts) {
    const literals = query.literals(part);
    if (literals === null) return null;
    for (const value of literals) all.add(value);
  }
  return all.size === 2 && all.has(true) && all.has(false) ? types.bool : types.enumOf(types.internEnum([...all]));
}

function keyedRead(cx: FormContext, draft: DraftOf<"keyedField">, source: HirExpr, owner: TyId): HirExpr {
  const { query } = cx;
  const { object, key, ty } = draft;
  if (object.kind === "error") return object;
  if (object.ty === query.types.never) return unreached(cx, [object, key], ty);
  const param = query.as(owner, "param");
  const keys = query.enumDef(key.ty);
  if (param === null || keys === null) return cx.issue(draft);
  // The argument may have properties the key does not select, or another type for one: the
  // read is then one of the value at the type of the constraint.
  const fields = query.objectFields(object.ty);
  if (fields?.length === keys.variants.length && fields.every((field) => query.isValueOf(ty, field))) return cx.issue(draft);
  return cx.issue({ ...draft, object: converted(cx, object, cx.constraint(param.def) ?? bug("a keyed property is one of the constraint"), source) });
}

// ------------------------------------------------------------------------------------
// Assignments
// ------------------------------------------------------------------------------------

function assignment(cx: FormContext, draft: DraftOf<"assign">, source: HirExpr): HirExpr {
  const { types } = cx.query;
  const { place, op, value, ty } = draft;
  if (!isPlaceExpr(place)) return neverCompletes(cx, place) ? unreached(cx, [asRead(cx, place), value], ty) : rejectTarget(cx, place, source);
  if (op === "concat") return cx.issue({ ...draft, value: displayed(cx, value, source) });
  if (op !== "coalesce" || place.ty === types.error || value.ty === types.error) return cx.issue(draft);
  const present = cx.query.presentPart(place.ty);
  // `place ??= value` where the place holds nothing but absent values.
  if (present === types.never) return value.ty === place.ty ? cx.issue({ ...draft, op: "set" }) : after(cx, [place], value);
  // The place always has a value.
  if (!cx.query.is(place.ty, "option")) return converted(cx, asRead(cx, place), ty, source);
  if (value.ty === present || value.ty === place.ty) return cx.issue(draft);
  // The argument makes the value one that can be absent, and the place admits more.
  const stored = cx.issue({ ...draft, ty: place.ty, value: converted(cx, value, place.ty, source) });
  return narrowed(cx, { kind: "narrow", ty, span: draft.span, how: "some", proof: "flow", value: stored });
}

/** The target of an assignment as an operand of its own: a read of an element may miss, a write does not. */
function asRead(cx: FormContext, place: HirExpr): HirExpr {
  if (place.kind !== "index") return place;
  const { object, index } = place;
  const fixed = cx.query.as(object.ty, "fixed");
  const at = index.kind === "literal" && index.value.kind === "int" ? index.value.value : null;
  const isInside = fixed !== null && at !== null && at >= 0n && at < BigInt(fixed.len);
  return isInside ? place : { ...place, ty: cx.query.types.option(place.ty) };
}

/**
 * A property of a type parameter stopped being a place: the argument stores it at another
 * type than the constraint, so that the value written does not fit, or does not have it.
 */
function rejectTarget(cx: FormContext, target: HirExpr, source: HirExpr): HirExpr {
  if (target.kind === "error") return target;
  return cx.reject(source, {
    code: "MT7041",
    span: target.span,
    message: `a value of type \`${printTy(cx.query.types, target.ty)}\` is written to a property that the type argument does not store at that type`,
  });
}
