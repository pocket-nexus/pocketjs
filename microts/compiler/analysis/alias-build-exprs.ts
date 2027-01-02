// Expressions. An expression whose type holds objects yields a `Ref`: the place it names,
// or a temporary with a new object. Every other expression yields null, after it has
// emitted what it reads and writes.

import { isIntrinsicId, intrinsicInfo } from "../hir/intrinsics.ts";
import { type HirExpr, type HirLambdaExpr, type HirNarrowExpr, type HirObjectExpr, type HirOptChainExpr, isSolidExpr, isTaskExpr, isVueExpr } from "../hir/nodes.ts";
import { changesAbsence, forEachChildExpr, walkExpr } from "../hir/visit.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { LocalId, TyId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { LiteralValue } from "../types/keys.ts";
import { assignment } from "./alias-build-assign.ts";
import { lowerCall } from "./alias-build-calls.ts";
import { choose, whenAbsent } from "./alias-build-conditions.ts";
import { lowerIntrinsic } from "./alias-build-intrinsics.ts";
import { elementNow, keyStep, presentElement } from "./alias-build-positions.ts";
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
      if (b.closures.staticLocal(expr.local) !== null) return null;
      if (b.holdsObjects(expr.ty)) return { ...b.local(expr.local), exprs: [expr.id] };
      readCaptured(b, expr.local, expr.span);
      return null;
    case "global":
      return b.closures.staticGlobal(expr.def) === null && b.holdsObjects(expr.ty) ? b.refTo(b.paths.roots.global(expr.def), [], [expr.id]) : null;
    case "lambda":
      b.mark({ kind: "closure", def: expr.def }, expr.span);
      return closureValue(b, expr);
    case "unary": {
      const isTest = expr.op === "isSome" || expr.op === "isNull" || expr.op === "isUndefined";
      const ref = lowerExpr(b, expr.operand);
      if (ref !== null) b.emit({ kind: "read", span: expr.operand.span, place: isTest ? { ...ref, steps: [...ref.steps, { kind: "presence" }], exprs: [] } : ref });
      return null;
    }
    case "binary":
      consumeAll(b, [expr.left, expr.right]);
      return null;
    case "template":
      consumeAll(b, expr.parts.flatMap((part) => (part.kind === "expr" ? [part.value] : [])));
      return null;
    case "logical":
      if (expr.op !== "coalesce") {
        const right = (): void => consume(b, expr.right);
        if (expr.op === "and") choose(b, expr.left, right, () => {});
        else choose(b, expr.left, () => {}, right);
        return null;
      }
      if (b.holdsObjects(expr.ty)) {
        const left = lowerExpr(b, expr.left);
        if (changesAbsence(b.types, expr)) return left && { ...payload(left), lifted: true, exprs: [...left.exprs, expr.id] };
        return chosen(b, expr, (take) => whenAbsent(b, expr.left, () => take(lowerExpr(b, expr.right), expr.right.span), () => take(left, expr.left.span)));
      }
      consume(b, expr.left);
      whenAbsent(b, expr.left, () => consume(b, expr.right), () => {});
      return null;
    case "cond":
      if (b.holdsObjects(expr.ty)) {
        return chosen(b, expr, (take) => choose(b, expr.cond, () => take(lowerExpr(b, expr.then), expr.then.span), () => take(lowerExpr(b, expr.else), expr.else.span)));
      }
      choose(b, expr.cond, () => consume(b, expr.then), () => consume(b, expr.else));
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
      return below(b, expr, object, { kind: "elem", index: elementNow(b, expr.index) }, elem !== undefined && expr.ty !== elem);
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
      if (expr.how === "some") return lift(value);
      // The storage of a newtype is that of its base.
      if (expr.how === "newtype-unwrap") return { ...value, exprs: [...value.exprs, expr.id] };
      return { ...value, conversion: conversionOf(b, expr.value.ty, expr.ty) };
    }
    case "narrow": {
      const value = narrowing(b, expr);
      b.mark({ kind: "narrow", expr }, expr.span);
      return value;
    }
    case "seq":
      b.statements(expr.stmts);
      return lowerExpr(b, expr.value);
    default:
      return dialectOperation(b, expr);
  }
}

/** The environment of a stored function is a part of its value, so a read of a number in it counts like one of an object. */
export function readCaptured(b: Builder, local: LocalId, span: Span): void {
  if (!b.owners.has(b.program.locals.get(local).owner) && !b.closures.isPromoted(local)) b.emit({ kind: "read", span, place: b.local(local) });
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
  b.emit({ kind: "copy", span, local, src, origin, hasDefault: false });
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

/** A name for the place while other code runs. */
export function held(b: Builder, place: Ref, ty: TyId, span: Span): Ref {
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

/** Whether the operation itself, apart from its operands, can run any code of the program. */
export function runsCode(expr: HirExpr): boolean {
  switch (expr.kind) {
    case "await":
      return true;
    case "vue.refValue":
    case "vue.reactiveValue":
    case "vue.model":
    case "vue.hasSlot":
      // A read of a cell.
      return false;
    default:
      // A core expression runs the code of its operands alone. A call is an operation of its own in the analysis.
      return isSolidExpr(expr) || isVueExpr(expr) || isTaskExpr(expr);
  }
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

function narrowing(b: Builder, expr: HirNarrowExpr): Ref | null {
  const ref = narrowed(b, expr);
  const known = expr.how === "some" && expr.value.kind === "index" ? presentElement(b, expr.value) : null;
  if (known !== null) b.emit(known);
  return ref;
}

function narrowed(b: Builder, expr: HirNarrowExpr): Ref | null {
  if (!b.holdsObjects(expr.ty)) {
    consume(b, expr.value);
    return null;
  }
  const value = lowerExpr(b, expr.value);
  if (value === null) return null;
  const exprs = [...value.exprs, expr.id];
  // A narrowing without a proof is tested where it stands, so the slot is read there even
  // when the program drops the value: nothing may take the object out before.
  if (expr.proof !== "flow") b.emit({ kind: "read", span: expr.span, place: { ...value, lifted: false, steps: [...value.steps, { kind: "presence" }], exprs: [] } });
  switch (expr.how) {
    case "some":
      return value.lifted ? { ...value, lifted: false, exprs } : { ...value, steps: [...value.steps, { kind: "some" }], exprs };
    case "variant":
      return { ...value, steps: [...value.steps, { kind: "variant", name: String(memberTag(b, expr)) }], exprs };
    case "subunion":
      return { ...value, conversion: value.conversion === "none" ? "subset" : value.conversion, exprs };
    case "subenum":
    case "int-to-enum":
    case "str-to-enum":
    case "never":
    case "map-array":
      return { ...value, conversion: "other", exprs };
    default:
      return unreachable(expr.how, "narrowing");
  }
}

/** The discriminant of the member a `narrow<variant>` selects. */
function memberTag(b: Builder, expr: HirNarrowExpr): LiteralValue {
  const from = b.types.get(b.paths.strip(expr.value.ty));
  const to = b.types.get(b.paths.strip(expr.ty));
  const member = from.kind === "union" && to.kind === "object" ? b.types.unionDef(from.def).variants.find(({ shape }) => shape === to.shape) : undefined;
  return member?.tag ?? bug("a narrowing names no member of its union");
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
      b.mark({ kind: "declare", local: expr.binder, value: expr.base, isPayload: true }, expr.base.span);
      const body = lowerExpr(b, expr.body);
      if (body !== null) results.push({ ...(expr.body.ty === expr.ty ? body : lift(body)), exprs: [...body.exprs, expr.id] });
    },
    () => {
      if (base !== null) b.emit({ kind: "read", span, place: base });
    },
  );
  return results[0] ?? null;
}

/**
 * The place as the payload of an option of it. A place that is the payload of an option
 * already has no storage for the option between the two, so the result is a new value.
 */
function lift(ref: Ref): Ref {
  return ref.lifted ? { ...ref, conversion: "other" } : { ...ref, lifted: true };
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

/** One of two objects: a temporary that each alternative gives to `take`. */
function chosen(b: Builder, expr: HirExpr, build: (take: (src: Ref | null, span: Span) => void) => void): Ref {
  const local = b.temporary(expr.ty);
  b.emit({ kind: "fresh", span: expr.span, local });
  build((src, span) => {
    if (src !== null) b.emit({ kind: "copy", span, local, src, origin: "chosen", hasDefault: expr.kind === "logical" && span === expr.left.span });
  });
  return b.local(local);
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
export function dialectOperation(b: Builder, expr: HirExpr): Ref | null {
  const unknown = b.refTo(b.paths.roots.opaque);
  forEachChildExpr(expr, (child) => {
    const src = lowerExpr(b, child);
    if (src !== null) initialise(b, unknown, { kind: "elem", index: { kind: "unknown" } }, src, child.span);
  });
  if (runsCode(expr)) b.mark({ kind: "unknown" }, expr.span);
  return b.holdsObjects(expr.ty) ? elementOf(unknown) : null;
}
