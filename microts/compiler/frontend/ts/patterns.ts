// Destructuring.
//
// A pattern becomes one statement per name. A name bound to a part of a place is
// initialised from that place: `const { pos } = sprite` is `const pos = sprite.pos`.
//
// - A default applies to an absent part. The expression is dropped where the type of the
//   part says that it is always present.
// - The rest of an array is a new array of the elements from that position on; the rest of
//   a tuple is the tuple of the elements that remain.
// - The rest of an object is a new object with each property the type declares and the
//   pattern does not name. A union has no such type, so the rest of one is rejected.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import { placeRoot } from "../../hir/visit.ts";
import { assert } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import { canBe, isOpen, testAbsence, withoutAbsences } from "./absence.ts";
import { callAccessor } from "./calls.ts";
import { widenInferred } from "./coerce.ts";
import { readTwice } from "./conditions.ts";
import type { FnContext } from "./context.ts";
import { bindLocal, bindVariable, initialise } from "./decls.ts";
import { check } from "./dispatch.ts";
import type { VariableForm } from "./entities.ts";
import { atSequence, intrinsic, isTextType, toText } from "./exprs-kit.ts";
import { readElement, readProperty } from "./members.ts";
import { narrowReference } from "./narrow.ts";
import { fallbacksOf, leavesOf, type Pattern, type PatternLeaf, patternOf, type PatternPart, type PatternTarget, sourceType } from "./patterns-syntax.ts";
import { assignTo } from "./places.ts";
import { type Reader, readerOf, runsCode } from "./reread.ts";
import { denotationOf, resolve } from "./resolve.ts";

/** What the names of a binding pattern are. */
export type PatternMode =
  /** The names of a declaration, which its scope has hoisted. */
  | { readonly kind: "declare"; readonly form: VariableForm }
  /** Names that get their local here: those of a parameter and of the variable of a `for…of`. */
  | { readonly kind: "bind"; readonly mutable: boolean };

type Mode = PatternMode | { readonly kind: "assign" };

/** Emits the statements that take `value` apart and bind the names. `value` is evaluated once. */
export function bindPattern(cx: FnContext, name: ts.BindingName, value: HirExpr, mode: PatternMode): void {
  if (ts.isIdentifier(name)) write(cx, { kind: "leaf", node: name }, value, mode);
  else takeApart(cx, patternOf(cx, name), value, mode);
}

/**
 * A destructuring assignment `[a, b] = value`, `({ x: p.x } = value)`. The value is
 * evaluated before a target is written. The result is the value of the whole expression,
 * or nothing when it is dropped.
 */
export function assignPattern(cx: FnContext, node: ts.ArrayLiteralExpression | ts.ObjectLiteralExpression, value: HirExpr, isDropped: boolean): HirExpr {
  const { hir } = cx;
  const span = cx.span(node);
  return cx.sequence(span, () => {
    const pattern = patternOf(cx, node);
    if (isDropped) {
      takeApart(cx, pattern, value, { kind: "assign" });
      return hir.unitLit(span);
    }
    const items = pattern.kind === "array" ? literalItems(value) : null;
    if (items === null) {
      const whole = readerOf(cx, value, false);
      takeApart(cx, pattern, whole(), { kind: "assign" });
      return whole();
    }
    const kept = holdAll(cx, items);
    const literal = (): HirExpr => literalOf(cx, value, kept.map((item) => item()));
    takeApart(cx, pattern, literal(), { kind: "assign" });
    return literal();
  });
}

// ------------------------------------------------------------------------------------
// Taking a value apart
// ------------------------------------------------------------------------------------

function takeApart(cx: FnContext, pattern: Pattern, value: HirExpr, mode: Mode): void {
  if (value.ty === cx.types.error) return poison(cx, pattern, value, mode);
  const items = pattern.kind === "array" ? literalItems(value) : null;
  if (items !== null) return takeItems(cx, pattern, items, mode);
  const subject = pattern.kind === "array" ? elementsOf(cx, value, pattern.node) : value;
  if (pattern.parts.length === 0 && pattern.rest === null) {
    if (placeRoot(subject) === null) cx.emit(cx.hir.exprStmt(subject));
    return;
  }
  const source = readerOf(cx, subject, staysInPlace(cx, pattern, subject, mode));
  for (const part of pattern.parts) deliver(cx, part, readPart(cx, pattern, part, source), mode);
  if (pattern.rest !== null) give(cx, pattern.rest, pattern.kind === "array" ? restOfArray(cx, pattern, source) : restOfObject(cx, pattern, source), mode);
}

/** A string is taken apart into its code points, as an iterator of it yields them. */
function elementsOf(cx: FnContext, value: HirExpr, at: ts.Node): HirExpr {
  const { types } = cx;
  return isTextType(cx, value.ty) ? intrinsic(cx, "str.chars", [toText(cx, value)], types.array(types.str), cx.span(at)) : atSequence(cx, value);
}

/** Whether `value`, a place, holds the same object until the last part of the pattern is read. */
function staysInPlace(cx: FnContext, pattern: Pattern, value: HirExpr, mode: Mode): boolean {
  const reads = pattern.parts.length + (pattern.rest === null ? 0 : 1);
  if (reads === 1 && pattern.rest === null) return true;
  if (fallbacksOf(pattern).some(runsCode)) return false;
  if (mode.kind !== "assign") return true;
  const root = placeRoot(value);
  return leavesOf(pattern).every(({ node }) => {
    if (!ts.isIdentifier(node)) return false;
    const to = resolve(cx, node);
    if (to.kind === "local") return root?.kind !== "local" || root.local !== to.local;
    return to.kind !== "global" || root?.kind !== "global" || root.def !== to.def;
  });
}

function readPart(cx: FnContext, pattern: Pattern, { key, at, target, fallback }: PatternPart, source: Reader): HirExpr {
  if (key === null) return cx.poisoned(at);
  if (typeof key === "number") return readElement(cx, source(), key, at);
  const type = sourceType(cx, pattern.node);
  const property = type && cx.checker.getPropertyOfType(type, key);
  const member = property === undefined ? null : denotationOf(cx.program, property, at);
  if (member?.kind === "function") return cx.unsupported(at, "destructuring a method", `write \`.${key}\` on the object`);
  if (member?.kind === "accessor") return callAccessor(cx, member.accessor, at, "get", source());
  const value = readProperty(cx, source(), key, at);
  // The checker narrows the property of a narrowed path, as it does for `object.key`.
  const isName = target.kind === "leaf" && ts.isBindingElement(target.node.parent);
  return isName && fallback === null ? narrowReference(cx, target.node, value) : value;
}

function deliver(cx: FnContext, { target, fallback }: PatternPart, value: HirExpr, mode: Mode): void {
  give(cx, target, fallback === null ? value : withFallback(cx, value, fallback, target), mode);
}

/** `value`, or the default where it is `undefined`. */
function withFallback(cx: FnContext, value: HirExpr, fallback: ts.Expression, target: PatternTarget): HirExpr {
  const { types, hir } = cx;
  const ty = types.get(value.ty);
  // An instance of a type parameter can be absent; the type lowering says whether this one can.
  if (ty.kind === "param" && cx.lowerType(cx.tsType(target.node), target.node) === types.error) return cx.poisoned(fallback);
  if (ty.kind !== "option" || !canBe(cx, value.ty, "undefined")) return value;
  const { inner } = ty;
  const { span } = value;
  if (!isOpen(cx, inner) && !canBe(cx, inner, "null")) return hir.expr("logical", { op: "coalesce", left: value, right: check(cx, fallback, inner) }, inner, span);
  // `null` selects no default, and `??` would take it for absent.
  return readTwice(cx, value, (read) => {
    const cond = testAbsence(cx, read(), "undefined", span);
    const then = check(cx, fallback, inner);
    return then.ty === types.error ? then : hir.expr("cond", { cond, then, else: withoutAbsences(cx, read(), ["undefined"], "flow") }, inner, span);
  });
}

function give(cx: FnContext, target: PatternTarget, value: HirExpr, mode: Mode): void {
  if (target.kind === "leaf") write(cx, target, value, mode);
  else takeApart(cx, target, value, mode);
}

function write(cx: FnContext, { node }: PatternLeaf, value: HirExpr, mode: Mode): void {
  if (mode.kind === "assign") return cx.emit(cx.hir.exprStmt(assignTo(cx, node, value, node)));
  assert(ts.isIdentifier(node), "a binding pattern declares names");
  if (mode.kind === "declare") return initialise(cx, bindVariable(cx, node, value.ty, mode.form), value, node);
  const local = bindLocal(cx, node, { ty: value.ty, mutable: mode.mutable, origin: "let" });
  cx.emit(cx.hir.let(local, value, cx.span(node)));
}

/** The value was reported: every name exists and has no value. */
function poison(cx: FnContext, pattern: Pattern, value: HirExpr, mode: Mode): void {
  cx.emit(cx.hir.exprStmt(value));
  for (const leaf of leavesOf(pattern)) write(cx, leaf, cx.poisoned(leaf.node), mode);
}

// ------------------------------------------------------------------------------------
// An array literal on the right
// ------------------------------------------------------------------------------------

/** The items of an array or tuple literal without a spread. */
function literalItems(value: HirExpr): readonly HirExpr[] | null {
  if (value.kind === "tuple") return value.elems;
  if (value.kind !== "array") return null;
  const items = value.parts.flatMap((part) => (part.kind === "item" ? [part.value] : []));
  return items.length === value.parts.length ? items : null;
}

/** The literal with other expressions for its items. */
function literalOf({ hir }: FnContext, { kind, ty, span }: HirExpr, items: readonly HirExpr[]): HirExpr {
  return kind === "tuple" ? hir.expr("tuple", { elems: items }, ty, span) : hir.expr("array", { parts: items.map((value) => ({ kind: "item" as const, value })) }, ty, span);
}

function holdAll(cx: FnContext, items: readonly HirExpr[]): readonly Reader[] {
  return items.map((item) => {
    const local = cx.temp(widenInferred(cx, item));
    return () => cx.hir.localRef(local, item.span);
  });
}

/**
 * The array is not made. Its items are evaluated in order, each into the name it belongs to
 * when nothing else happens in between, and into a local otherwise.
 */
function takeItems(cx: FnContext, pattern: Pattern, items: readonly HirExpr[], mode: Mode): void {
  const { hir, types } = cx;
  const at = (key: PatternPart["key"]): number => (typeof key === "number" ? key : -1);
  // For a source annotated as an array, the checker takes every element for optional.
  const source = cx.tsType(pattern.node);
  const isExact = !cx.checker.isArrayType(source);
  const typed = (item: HirExpr): HirExpr => (isExact || item.ty === types.error || canBe(cx, item.ty, "undefined") ? item : hir.coerce("some", item, types.option(item.ty)));
  const isDirect = mode.kind !== "assign" && pattern.rest === null && pattern.parts.every(({ target, fallback }) => target.kind === "leaf" && fallback === null);
  if (isDirect) {
    for (const [position, item] of items.entries()) {
      const part = pattern.parts.find(({ key }) => key === position);
      if (part === undefined) cx.emit(hir.exprStmt(item));
      else deliver(cx, part, typed(widenInferred(cx, item)), mode);
    }
  }
  const held = isDirect ? [] : holdAll(cx, items);
  for (const part of pattern.parts) {
    const item = held[at(part.key)];
    if (item !== undefined) deliver(cx, part, typed(item()), mode);
    else if (at(part.key) >= items.length) deliver(cx, part, beyond(cx, items, part.at), mode);
  }
  if (pattern.rest === null) return;
  const rest = held.slice(restPosition(pattern)).map((item) => item());
  give(cx, pattern.rest, aggregate(cx, rest, pattern.node), mode);
}

/** An element after the last item of a source that is typed as an array. */
function beyond(cx: FnContext, [first]: readonly HirExpr[], at: ts.Node): HirExpr {
  if (first === undefined || first.ty === cx.types.error) return cx.unsupported(at, "an element of an empty array literal");
  return cx.hir.none(cx.types.option(first.ty), cx.span(at));
}

// ------------------------------------------------------------------------------------
// The rest
// ------------------------------------------------------------------------------------

/** The position of `...rest`, which comes last; positions without a name count. */
function restPosition({ node }: Pattern): number {
  if (ts.isArrayBindingPattern(node) || ts.isArrayLiteralExpression(node)) return node.elements.length - 1;
  return 0;
}

function restOfArray(cx: FnContext, pattern: Pattern, source: Reader): HirExpr {
  const { hir, types } = cx;
  const { node } = pattern;
  const from = restPosition(pattern);
  const value = source();
  const ty = types.get(value.ty);
  if (ty.kind === "tuple" || ty.kind === "fixed") {
    const length = ty.kind === "fixed" ? ty.len : ty.elems.length;
    const positions = Array.from({ length: Math.max(0, length - from) }, (_, i) => from + i);
    return aggregate(cx, positions.map((position) => readElement(cx, source(), position, node)), node);
  }
  const elem = types.elementType(value.ty);
  if (elem === undefined) return cx.unsupported(node, `the rest of a value of type ${cx.program.typeText(value.ty)}`);
  const start = hir.int(BigInt(from), types.i32, cx.span(node));
  return hir.expr("intrinsic", { op: "arr.slice", typeArgs: [], args: [value, start] }, types.array(elem), cx.span(node));
}

/** A tuple of the values, which is a fixed array when they have one type. */
function aggregate(cx: FnContext, elems: readonly HirExpr[], at: ts.Node): HirExpr {
  const { types, hir } = cx;
  const span = cx.span(at);
  const ty = types.tuple(elems.map((elem) => elem.ty));
  return types.get(ty).kind === "fixed" ? hir.expr("array", { parts: elems.map((value) => ({ kind: "item" as const, value })) }, ty, span) : hir.expr("tuple", { elems }, ty, span);
}

function restOfObject(cx: FnContext, { node, parts }: Pattern, source: Reader): HirExpr {
  const { types, hir } = cx;
  const first = source();
  const ty = types.get(first.ty);
  if (ty.kind !== "object") {
    return cx.unsupported(node, `the rest of a value of type ${cx.program.typeText(first.ty)}`, "name the properties you need");
  }
  const taken = new Set(parts.map(({ key }) => key));
  const fields = types.properties(ty.shape).filter((field) => !taken.has(field.name));
  const shape = types.internShape(fields.map((field) => ({ ...field, readonly: false })));
  const span = cx.span(node);
  const values = fields.map(({ name }) => ({ kind: "field" as const, name, value: readProperty(cx, source(), name, node), span }));
  const rest: TyId = types.object(shape);
  return hir.expr("object", { shape, parts: values }, rest, span);
}
