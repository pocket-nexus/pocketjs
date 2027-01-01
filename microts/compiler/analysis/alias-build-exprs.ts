// Expressions. An expression whose type holds objects yields a `Ref`: the place it names,
// or a temporary with a new object. Every other expression yields null, after it has
// emitted what it reads and writes.

import { isIntrinsicId, intrinsicInfo } from "../hir/intrinsics.ts";
import type { HirAssignExpr, HirExpr, HirLambdaExpr, HirNarrowExpr, HirObjectExpr, HirOptChainExpr } from "../hir/nodes.ts";
import { forEachChildExpr, walkExpr } from "../hir/visit.ts";
import { bug } from "../support/assert.ts";
import type { LocalId, TyId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { LiteralValue } from "../types/keys.ts";
import { lowerCall } from "./alias-build-calls.ts";
import { lowerIntrinsic } from "./alias-build-intrinsics.ts";
import type { Builder } from "./alias-build.ts";
import type { Conversion, IndexExpr, Origin, Ref, RefStep } from "./alias-ops.ts";

export function lowerExpr(b: Builder, expr: HirExpr): Ref | null {
  switch (expr.kind) {
    case "literal":
    case "enumLit":
    case "fnRef":
    case "error":
      return null;
    case "local":
      return b.closures.staticLocal(expr.local) === null && b.holdsObjects(expr.ty) ? { ...b.local(expr.local), exprs: [expr.id] } : null;
    case "global":
      return b.closures.staticGlobal(expr.def) === null && b.holdsObjects(expr.ty) ? b.refTo(b.paths.roots.global(expr.def), [], [expr.id]) : null;
    case "lambda":
      return closureValue(b, expr);
    case "unary":
      consume(b, expr.operand);
      return null;
    case "binary":
      consumeAll(b, [expr.left, expr.right]);
      return null;
    case "template":
      consumeAll(b, expr.parts.flatMap((part) => (part.kind === "expr" ? [part.value] : [])));
      return null;
    case "logical":
      if (expr.op === "coalesce" && b.holdsObjects(expr.ty)) return chosen(b, expr, expr.left, expr.right, lowerExpr(b, expr.left));
      consume(b, expr.left);
      b.branch(() => consume(b, expr.right), () => {});
      return null;
    case "cond":
      consume(b, expr.cond);
      if (b.holdsObjects(expr.ty)) return chosen(b, expr, expr.then, expr.else, null);
      b.branch(() => consume(b, expr.then), () => consume(b, expr.else));
      return null;
    case "call":
      return lowerCall(b, expr);
    case "intrinsic":
      return lowerIntrinsic(b, expr);
    case "field":
      return below(b, expr, lowerObject(b, expr.object), { kind: "field", name: expr.name });
    case "tupleField":
      return below(b, expr, lowerObject(b, expr.object), { kind: "tupleField", index: expr.index });
    case "index": {
      const object = lowerWhile(b, expr.object, [expr.index]);
      consume(b, expr.index);
      const elem = b.types.elementType(b.paths.strip(expr.object.ty));
      return below(b, expr, object, { kind: "elem", index: indexValue(b, expr.index) }, elem !== undefined && expr.ty !== elem);
    }
    case "keyedField": {
      const object = lowerWhile(b, expr.object, [expr.key]);
      consume(b, expr.key);
      return below(b, expr, object, keyStep(b, expr.key));
    }
    case "optChain":
      return optionalChain(b, expr);
    case "object":
      return objectLiteral(b, expr);
    case "array": {
      const out = b.fresh(expr.ty, expr.span);
      const elem = b.types.elementType(expr.ty);
      let position: number | null = 0;
      for (const part of expr.parts) {
        const value = lowerExpr(b, part.value);
        if (part.kind === "spread") {
          if (value !== null && elem !== undefined) copyElements(b, out, value, elem, part.value.span, "copied");
          position = null;
          continue;
        }
        if (value !== null) initialise(b, out, { kind: "elem", index: position === null ? { kind: "unknown" } : { kind: "affine", base: null, offset: position } }, value, part.value.span);
        if (position !== null) position++;
      }
      return out;
    }
    case "tuple": {
      const out = b.fresh(expr.ty, expr.span);
      expr.elems.forEach((elem, index) => {
        const value = lowerExpr(b, elem);
        if (value !== null) initialise(b, out, { kind: "tupleField", index }, value, elem.span);
      });
      return out;
    }
    case "assign":
      return assignment(b, expr);
    case "coerce": {
      if (expr.how === "to-view") return dialectOperation(b, expr);
      if (!b.holdsObjects(expr.ty)) {
        consume(b, expr.value);
        return null;
      }
      const value = lowerExpr(b, expr.value);
      if (value === null) return null;
      if (expr.how === "some") return { ...value, lifted: true };
      return { ...value, conversion: conversionOf(b, expr.value.ty, expr.ty) };
    }
    case "narrow":
      return narrowing(b, expr);
    case "seq":
      b.statements(expr.stmts);
      return lowerExpr(b, expr.value);
    default:
      return dialectOperation(b, expr);
  }
}

/** Evaluates an expression for a scalar result: an object is read, not named. */
export function consume(b: Builder, expr: HirExpr): void {
  const ref = lowerExpr(b, expr);
  if (ref !== null) b.emit({ kind: "read", span: expr.span, place: ref });
}

function consumeAll(b: Builder, exprs: readonly HirExpr[]): void {
  const values = exprs.map((expr, i) => {
    const ref = lowerExpr(b, expr);
    return ref !== null && exprs.slice(i + 1).some(mayWrite) ? copyOf(b, ref, expr.ty, expr.span) : ref;
  });
  values.forEach((place, i) => {
    if (place !== null) b.emit({ kind: "read", span: exprs[i]?.span ?? bug("an operand has no expression"), place });
  });
}

/** A temporary with the value a place has now. */
export function copyOf(b: Builder, src: Ref, ty: TyId, span: Span, origin: Origin = "copied"): Ref {
  const local = b.temporary(ty);
  b.emit({ kind: "copy", span, local, src, origin, choice: false });
  return b.local(local);
}

/** The object an expression names. A new object stays in its temporary. */
function lowerObject(b: Builder, expr: HirExpr): Ref {
  return lowerExpr(b, expr) ?? b.fresh(expr.ty, expr.span);
}

/**
 * A place that is used after `later` has been evaluated. JavaScript has the object at this
 * point, so the name is held while the rest runs.
 */
export function lowerWhile(b: Builder, expr: HirExpr, later: readonly HirExpr[]): Ref {
  const place = lowerObject(b, expr);
  return later.some(mayWrite) ? held(b, place, expr.ty, expr.span) : place;
}

function held(b: Builder, place: Ref, ty: TyId, span: Span): Ref {
  const local = b.temporary(ty);
  b.emit({ kind: "hold", span, local, place });
  return { ...b.local(local), lifted: place.lifted, conversion: place.conversion };
}

/** Whether the evaluation can write to any place. */
export function mayWrite(expr: HirExpr): boolean {
  let found = false;
  walkExpr(expr, {
    enterExpr(at) {
      if (at.kind === "call" || at.kind === "assign" || at.kind.includes(".") || at.kind === "await") found = true;
      if (at.kind === "intrinsic" && isIntrinsicId(at.op)) {
        const { effect, callbacks } = intrinsicInfo(at.op);
        if (effect === "mutate" || callbacks.length > 0) found = true;
      }
      return !found;
    },
  });
  return found;
}

// ------------------------------------------------------------------------------------
// Places
// ------------------------------------------------------------------------------------

/** A part of `object`. A scalar part is read here. */
function below(b: Builder, expr: HirExpr, object: Ref, step: RefStep, lifted = false): Ref | null {
  const place: Ref = { root: object.root, steps: [...object.steps, step], lifted, conversion: object.conversion === "subset" ? "none" : object.conversion, exprs: [expr.id] };
  if (b.holdsObjects(expr.ty)) return place;
  b.emit({ kind: "read", span: expr.span, place });
  return null;
}

function keyStep(b: Builder, key: HirExpr): RefStep {
  if (key.kind === "enumLit") return { kind: "field", name: String(b.types.enumDef(key.def).variants[key.variant] ?? bug("an enum literal has no variant")) };
  return { kind: "keyed", key: indexValue(b, key) };
}

function narrowing(b: Builder, expr: HirNarrowExpr): Ref | null {
  if (!b.holdsObjects(expr.ty)) {
    consume(b, expr.value);
    return null;
  }
  const value = lowerExpr(b, expr.value);
  if (value === null) return null;
  const exprs = [...value.exprs, expr.id];
  switch (expr.how) {
    case "some":
      return value.lifted ? { ...value, lifted: false, exprs } : { ...value, steps: [...value.steps, { kind: "some" }], exprs };
    case "variant":
      return { ...value, steps: [...value.steps, { kind: "variant", name: String(memberTag(b, expr)) }], exprs };
    case "subunion":
      return { ...value, conversion: value.conversion === "none" ? "subset" : value.conversion, exprs };
    default:
      return { ...value, conversion: "other", exprs };
  }
}

/** The discriminant of the member a `narrow<variant>` selects. */
function memberTag(b: Builder, expr: HirNarrowExpr): LiteralValue {
  const from = b.types.get(b.paths.strip(expr.value.ty));
  const to = b.types.get(b.paths.strip(expr.ty));
  const member = from.kind === "union" && to.kind === "object" ? b.types.unionDef(from.def).variants.find(({ shape }) => shape === to.shape) : undefined;
  return member?.tag ?? bug("a narrowing names no member of its union");
}

/** The position an integer expression stands for. Emits nothing. */
export function indexValue(b: Builder, expr: HirExpr): IndexExpr {
  switch (expr.kind) {
    case "literal":
      return expr.value.kind === "int" ? { kind: "affine", base: null, offset: Number(expr.value.value) } : { kind: "unknown" };
    case "enumLit":
      return { kind: "affine", base: null, offset: expr.variant };
    case "local":
      return b.closures.isPromoted(expr.local) || !b.isPosition(expr.ty) ? { kind: "unknown" } : { kind: "affine", base: expr.local, offset: 0 };
    case "coerce":
      return expr.how === "int-widen" ? indexValue(b, expr.value) : { kind: "unknown" };
    case "binary": {
      if (expr.op !== "add" && expr.op !== "sub") return { kind: "unknown" };
      const left = indexValue(b, expr.left);
      const right = indexValue(b, expr.right);
      if (right.kind === "affine" && right.base === null) return moved(left, expr.op === "add" ? right.offset : -right.offset);
      return expr.op === "add" && left.kind === "affine" && left.base === null ? moved(right, left.offset) : { kind: "unknown" };
    }
    case "intrinsic": {
      const [array] = expr.args;
      const place = expr.op === "arr.length" && array !== undefined ? plainPlace(b, array) : null;
      return place === null ? { kind: "unknown" } : { kind: "length", array: place, offset: 0 };
    }
    default:
      return { kind: "unknown" };
  }
}

function moved(index: IndexExpr, by: number): IndexExpr {
  return index.kind === "affine" || index.kind === "length" ? { ...index, offset: index.offset + by } : { kind: "unknown" };
}

/** The place an expression names, when its evaluation has no effect. Emits nothing. */
function plainPlace(b: Builder, expr: HirExpr): Ref | null {
  const extend = (object: HirExpr, step: RefStep): Ref | null => {
    const place = plainPlace(b, object);
    return place === null ? null : { ...place, steps: [...place.steps, step] };
  };
  switch (expr.kind) {
    case "local":
      return b.local(expr.local);
    case "global":
      return b.refTo(b.paths.roots.global(expr.def));
    case "field":
      return extend(expr.object, { kind: "field", name: expr.name });
    case "tupleField":
      return extend(expr.object, { kind: "tupleField", index: expr.index });
    case "index":
      return extend(expr.object, { kind: "elem", index: indexValue(b, expr.index) });
    case "narrow":
      return expr.how === "some" || expr.how === "variant" ? plainPlace(b, expr.value) : null;
    default:
      return null;
  }
}

/** `base?.rest`: a place when the rest names one, which is then absent together with the base. */
function optionalChain(b: Builder, expr: HirOptChainExpr): Ref | null {
  const base = lowerExpr(b, expr.base);
  const { span } = expr;
  const results: Ref[] = [];
  b.branch(
    () => {
      if (base === null) b.emit({ kind: "fresh", span, local: expr.binder });
      else b.emit({ kind: "bind", span: expr.base.span, local: expr.binder, src: payload(base) });
      const body = lowerExpr(b, expr.body);
      if (body !== null) results.push({ ...body, exprs: [...body.exprs, expr.id], lifted: body.lifted || b.types.get(expr.body.ty).kind !== "option" });
    },
    () => {
      if (base !== null) b.emit({ kind: "read", span, place: base });
    },
  );
  return results[0] ?? null;
}

/** The value of a present option. */
export function payload(ref: Ref): Ref {
  return ref.lifted ? { ...ref, lifted: false } : { ...ref, steps: [...ref.steps, { kind: "some" }] };
}

// ------------------------------------------------------------------------------------
// New objects
// ------------------------------------------------------------------------------------

/** Writes one part of a new object. */
export function initialise(b: Builder, out: Ref, step: RefStep, src: Ref, span: Span, origin: Origin = "stored"): void {
  b.emit({ kind: "store", span, dst: { ...out, steps: [...out.steps, step] }, src, origin, scalar: false, fill: false, init: true });
}

/** A new array gets the elements of another one: its array is new, its elements are shared. */
export function copyElements(b: Builder, out: Ref, src: Ref, elem: TyId, span: Span, origin: Origin): void {
  if (b.holdsObjects(elem)) initialise(b, out, { kind: "elem", index: { kind: "unknown" } }, elementOf(src), span, origin);
  else b.emit({ kind: "read", span, place: { ...src, lifted: false, exprs: [] } });
}

/** Some element of an array. */
export function elementOf(array: Ref, index: IndexExpr = { kind: "unknown" }): Ref {
  return { ...array, steps: [...array.steps, { kind: "elem", index }], lifted: false, exprs: [] };
}

function objectLiteral(b: Builder, expr: HirObjectExpr): Ref {
  const out = b.fresh(expr.ty, expr.span);
  for (const part of expr.parts) {
    const value = lowerExpr(b, part.value);
    if (part.kind === "field") {
      const dst: Ref = { ...out, steps: [{ kind: "field", name: part.name }] };
      b.emit({ kind: "store", span: part.span, dst, src: value, origin: "stored", scalar: !b.holdsObjects(part.value.ty), fill: false, init: true });
      continue;
    }
    const source = b.types.get(b.paths.strip(part.value.ty));
    if (value === null || source.kind !== "object") continue;
    b.emit({ kind: "read", span: part.span, place: value });
    for (const field of b.types.shape(source.shape).fields) {
      if (b.holdsObjects(field.ty)) initialise(b, out, { kind: "field", name: field.name }, { ...value, steps: [...value.steps, { kind: "field", name: field.name }], lifted: false, exprs: [] }, part.span, "copied");
    }
  }
  return out;
}

/** The value of an escaping lambda: its environment gets every captured variable. */
function closureValue(b: Builder, expr: HirLambdaExpr): Ref | null {
  const facts = b.closures.lambda(expr.def);
  if (facts.kind !== "escaping") return null;
  const closure = b.temporary(expr.ty);
  const { span } = expr;
  b.emit({ kind: "fresh", span, local: closure });
  for (const { local, storage } of facts.captures) {
    if (storage !== "cell" && storage !== "variable" && b.holdsObjects(b.paths.localType(local))) b.emit({ kind: "capture", span, closure, captured: local, src: b.local(local) });
  }
  return b.local(closure);
}

/** One of two objects: a temporary that each alternative writes. `evaluated` is the first one when it has run already. */
function chosen(b: Builder, expr: HirExpr, first: HirExpr, second: HirExpr, evaluated: Ref | null): Ref {
  const local = b.temporary(expr.ty);
  b.emit({ kind: "fresh", span: expr.span, local });
  const take = (src: Ref | null, span: Span): void => {
    if (src !== null) b.emit({ kind: "copy", span, local, src, origin: "chosen", choice: true });
  };
  b.branch(
    () => take(expr.kind === "logical" ? evaluated : lowerExpr(b, first), first.span),
    () => take(lowerExpr(b, second), second.span),
  );
  return b.local(local);
}

// ------------------------------------------------------------------------------------
// Assignments
// ------------------------------------------------------------------------------------

function assignment(b: Builder, expr: HirAssignExpr): Ref | null {
  const { place: target, op, value, span } = expr;
  if (target.kind === "local" && !b.holdsObjects(target.ty)) return scalarVariable(b, expr, target.local);
  const objects = b.holdsObjects(target.ty);
  const dst = targetPlace(b, target, value);
  const store = (src: Ref | null, fill: boolean): void => b.emit({ kind: "store", span, dst, src, origin: "assigned", scalar: !objects, fill, init: false });
  if (op === "set") store(lowerExpr(b, value), false);
  else {
    b.emit({ kind: "read", span: target.span, place: dst });
    if (op !== "coalesce" && op !== "and" && op !== "or") {
      consume(b, value);
      store(null, false);
    } else {
      b.branch(() => store(lowerExpr(b, value), op === "coalesce"), () => {});
    }
  }
  if (!objects) return null;
  // After an append the last element is the one written, and `length` has changed.
  return { ...dst, steps: dst.steps.map((step) => (step.kind === "elem" && step.index.kind === "length" ? { kind: "elem", index: { kind: "unknown" } } : step)) };
}

/** The slot an assignment writes. The object around it is named before the value is evaluated. */
function targetPlace(b: Builder, target: HirExpr, value: HirExpr): Ref {
  const around = (object: HirExpr, step: RefStep): Ref => {
    const ref = lowerWhile(b, object, [value]);
    return { root: ref.root, steps: [...ref.steps, step], lifted: false, conversion: "none", exprs: [] };
  };
  switch (target.kind) {
    case "local":
      return b.local(target.local);
    case "global":
      return b.refTo(b.paths.roots.global(target.def));
    case "field":
      return around(target.object, { kind: "field", name: target.name });
    case "tupleField":
      return around(target.object, { kind: "tupleField", index: target.index });
    case "index": {
      const object = lowerWhile(b, target.object, [target.index, value]);
      consume(b, target.index);
      return { root: object.root, steps: [...object.steps, { kind: "elem", index: positionNow(b, target.index, value) }], lifted: false, conversion: "none", exprs: [] };
    }
    case "keyedField": {
      const object = lowerWhile(b, target.object, [target.key, value]);
      consume(b, target.key);
      return { root: object.root, steps: [...object.steps, keyStep(b, target.key)], lifted: false, conversion: "none", exprs: [] };
    }
    case "narrow":
      return targetPlace(b, target.value, value);
    default:
      // A cell of a dialect.
      dialectOperation(b, target);
      return b.refTo(b.paths.roots.opaque);
  }
}

/** The position of an element that is used after `later` ran: a variable of it may have changed. */
function positionNow(b: Builder, index: HirExpr, later: HirExpr): IndexExpr {
  const value = indexValue(b, index);
  if ((value.kind !== "affine" && value.kind !== "length") || (value.kind === "affine" && value.base === null) || !mayWrite(later)) return value;
  const now = b.temporary(index.ty);
  b.emit({ kind: "setIndex", span: index.span, local: now, value });
  return { kind: "affine", base: now, offset: 0 };
}

function scalarVariable(b: Builder, { op, value, span, place }: HirAssignExpr, local: LocalId): null {
  const position = b.isPosition(place.ty);
  const set = (next: IndexExpr): void => {
    if (b.closures.isPromoted(local)) return;
    b.emit({ kind: "store", span, dst: b.local(local), src: null, origin: "assigned", scalar: true, fill: false, init: false });
    if (position) b.emit({ kind: "setIndex", span, local, value: next });
  };
  if (op === "and" || op === "or" || op === "coalesce") {
    b.branch(() => {
      consume(b, value);
      set({ kind: "unknown" });
    }, () => {});
    return null;
  }
  const given = indexValue(b, value);
  consume(b, value);
  if (op === "set") set(given);
  else if ((op === "add" || op === "sub") && given.kind === "affine" && given.base === null) set({ kind: "affine", base: local, offset: op === "add" ? given.offset : -given.offset });
  else set({ kind: "unknown" });
  return null;
}

// ------------------------------------------------------------------------------------
// Conversions and dialect operations
// ------------------------------------------------------------------------------------

/** What a coercion does to the objects of a value. */
function conversionOf(b: Builder, from: TyId, to: TyId): Conversion {
  return narrows(b, from, to) ? "narrower" : "other";
}

/** Somewhere in the types an object becomes an object with fewer properties. */
function narrows(b: Builder, from: TyId, to: TyId): boolean {
  const { types, paths } = b;
  const source = types.get(paths.strip(from));
  const target = types.get(paths.strip(to));
  if (source.kind === "object" && target.kind === "object") return source.shape !== target.shape;
  const inner = types.elementType(paths.strip(from));
  const outer = types.elementType(paths.strip(to));
  if (inner !== undefined && outer !== undefined) return narrows(b, inner, outer);
  return source.kind === "tuple" && target.kind === "tuple" && source.elems.some((elem, i) => narrows(b, elem, target.elems[i] ?? elem));
}

/**
 * An operation of a dialect. What it does with its operands is not known here: each object
 * it gets has a second name that is always in use, and so has the object it yields.
 */
function dialectOperation(b: Builder, expr: HirExpr): Ref | null {
  const unknown = b.refTo(b.paths.roots.opaque);
  forEachChildExpr(expr, (child) => {
    const src = lowerExpr(b, child);
    if (src !== null) initialise(b, unknown, { kind: "elem", index: { kind: "unknown" } }, src, child.span);
  });
  return b.holdsObjects(expr.ty) ? elementOf(unknown) : null;
}
