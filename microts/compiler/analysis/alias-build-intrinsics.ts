// Library operations: what each does to the objects of its arguments and its result. An
// operation with a callback is the loop its definition describes, with the callback called,
// or built in place, in every round.

import type { HirExpr, HirFnDef, HirIntrinsicExpr } from "../hir/nodes.ts";
import { bug } from "../support/assert.ts";
import type { LocalId, TyId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import { type CallbackArg, callWith } from "./alias-build-calls.ts";
import { consume, copyElements, copyOf, elementOf, held, initialise, lowerExpr, lowerWhile, mayWrite } from "./alias-build-exprs.ts";
import { elementNow, positionNow } from "./alias-build-positions.ts";
import type { Builder, Elements } from "./alias-build.ts";
import type { Edit, IndexExpr, Ref } from "./alias-ops.ts";

const FIRST: IndexExpr = { kind: "affine", base: null, offset: 0 };
const LAST: IndexExpr = { kind: "end", offset: 0 };
const SOMEWHERE: IndexExpr = { kind: "unknown" };

export function lowerIntrinsic(b: Builder, expr: HirIntrinsicExpr): Ref | null {
  const { op, args, span } = expr;
  const arg = (index: number): HirExpr => args[index] ?? bug(`${op} has no argument ${index}`);
  switch (op) {
    case "arr.length": {
      const array = lowerExpr(b, arg(0));
      if (array !== null) b.emit({ kind: "read", span, place: { ...array, steps: [...array.steps, { kind: "length" }] } });
      return null;
    }
    case "arr.at": {
      const array = lowerWhile(b, arg(0), [arg(1)]);
      consume(b, arg(1));
      const element: Ref = { ...elementOf(array, fromEitherEnd(b, arg(1), elementNow(b, arg(1)))), exprs: [expr.id], lifted: isLifted(b, expr) };
      if (b.holdsObjects(expr.ty)) return element;
      b.emit({ kind: "read", span, place: element });
      return null;
    }

    case "arr.slice":
    case "arr.toReversed":
    case "arr.flat": {
      const out = b.fresh(expr.ty, span);
      const array = lowerWhile(b, arg(0), args.slice(1));
      for (const other of args.slice(1)) consume(b, other);
      copyElements(b, out, op === "arr.flat" ? elementOf(array) : array, elementType(b, expr.ty), span, "copied");
      return out;
    }
    case "arr.concat": {
      const out = b.fresh(expr.ty, span);
      const first = lowerWhile(b, arg(0), [arg(1)]);
      const second = lowerWhile(b, arg(1), []);
      for (const part of [first, second]) copyElements(b, out, part, elementType(b, expr.ty), span, "copied");
      return out;
    }
    case "arr.with": {
      const out = b.fresh(expr.ty, span);
      const array = lowerWhile(b, arg(0), args.slice(1));
      consume(b, arg(1));
      const at = positionNow(b, arg(1), arg(2));
      const value = lowerExpr(b, arg(2));
      copyElements(b, out, array, elementType(b, expr.ty), span, "copied");
      if (value !== null) initialise(b, out, { kind: "elem", index: at }, value, span);
      return out;
    }
    case "val.copy":
    case "arr.filled":
      // Every element of `filled` is a copy of its own.
      for (const other of args) consume(b, other);
      return b.holdsObjects(expr.ty) ? b.fresh(expr.ty, span) : null;

    case "arr.filledShared": {
      for (const other of args) if (other !== arg(1)) consume(b, other);
      const value = lowerExpr(b, arg(1));
      const out = b.holdsObjects(expr.ty) ? b.fresh(expr.ty, span) : null;
      if (out !== null && value !== null) fillWith(b, out, value, span, true);
      return out;
    }

    case "arr.push":
      return insert(b, expr, { kind: "append" }, LAST, arg(1));
    case "arr.unshift":
      return insert(b, expr, { kind: "insert", at: FIRST, count: 1 }, FIRST, arg(1));
    case "arr.insert":
      return insert(b, expr, { kind: "insert", at: positionOf(b, arg(1), args), count: 1 }, SOMEWHERE, arg(2));
    case "arr.pop":
      return remove(b, expr, { kind: "pop" });
    case "arr.shift":
      return remove(b, expr, { kind: "shift" });
    case "arr.removeAt":
      return remove(b, expr, { kind: "remove", at: positionOf(b, arg(1), args), count: 1, inserted: 0, range: false });
    case "arr.removeRange":
      return remove(b, expr, { kind: "remove", at: fromEitherEnd(b, arg(1), positionOf(b, arg(1), args)), count: counted(arg(2)), inserted: 0, range: true });
    case "arr.splice":
      return splice(b, expr, arg(3));
    case "arr.clear":
      return remove(b, expr, { kind: "clear" });
    case "arr.truncate":
      return remove(b, expr, { kind: "truncate" });
    case "arr.reverse":
      return remove(b, expr, { kind: "reverse" });
    case "arr.sort":
      return sort(b, expr);
    case "arr.fillRange":
    case "arr.fillRangeShared":
    case "arr.fillRect":
    case "arr.copyRange":
    case "arr.copyRect":
      return overwrite(b, expr);

    case "arr.map":
    case "arr.flatMap":
    case "arr.generate":
      return build(b, expr);
    case "arr.filter": {
      const out = b.fresh(expr.ty, span);
      each(b, expr, (elements) => {
        const visited = heldElement(b, expr, elements);
        runCallback(b, expr, 1, elementArgs(b, expr, elements));
        if (visited !== null) b.branch(() => initialise(b, out, { kind: "elem", index: SOMEWHERE }, visited, span, "copied"), () => {});
      });
      return out;
    }
    case "arr.find":
    case "arr.findLast":
      return find(b, expr, op === "arr.findLast");
    case "arr.findIndex":
    case "arr.findLastIndex":
    case "arr.some":
    case "arr.every":
    case "arr.forEach":
      each(b, expr, (elements) => void runCallback(b, expr, 1, elementArgs(b, expr, elements)));
      return null;
    case "arr.reduce":
    case "arr.reduceRight":
      return reduce(b, expr, op === "arr.reduceRight");
    case "arr.toSorted": {
      const out = b.fresh(expr.ty, span);
      const elements = b.iterate(arg(0), span, true);
      copyElements(b, out, elements.array, elementType(b, expr.ty), span, "copied");
      // The comparison runs on the elements of the result, which are those the array had before
      // the first one: what a comparator writes is a write to an object both arrays hold.
      if (args[1] !== undefined) b.loop(() => void runCallback(b, expr, 1, comparatorArgs(b, expr, out)));
      b.emit({ kind: "edit", span, array: out, edit: { kind: "permute" }, result: null });
      return out;
    }
    default: {
      // Numbers, strings, and arrays that are only read. A result that is an array is new.
      // The operation runs after all operands and reads the objects that were named then.
      const operands = args.map((other, i) => {
        const ref = lowerExpr(b, other);
        return ref !== null && args.slice(i + 1).some(mayWrite) ? held(b, ref, other.ty, other.span) : ref;
      });
      for (const place of operands) if (place !== null) b.emit({ kind: "read", span, place });
      return b.holdsObjects(expr.ty) ? b.fresh(expr.ty, span) : null;
    }
  }
}

function elementType(b: Builder, array: TyId): TyId {
  return b.types.elementType(b.paths.strip(array)) ?? bug("an array operation has no element type");
}

/** The result is an option because there may be no element, not because the elements are options. */
function isLifted(b: Builder, expr: HirIntrinsicExpr): boolean {
  const [array] = expr.args;
  return array !== undefined && b.types.get(expr.ty).kind === "option" && elementType(b, array.ty) !== expr.ty;
}

function constant(expr: HirExpr): number | null {
  return expr.kind === "literal" && expr.value.kind === "int" ? Number(expr.value.value) : null;
}

/** The number of elements a range has; none where the constant is negative. */
function counted(expr: HirExpr): number | null {
  const count = constant(expr);
  return count === null ? null : Math.max(0, count);
}

/** A position that counts from the end of the array when it is negative. */
function fromEitherEnd(b: Builder, expr: HirExpr, position: IndexExpr): IndexExpr {
  const ty = b.types.get(expr.ty);
  return ty.kind === "int" && !ty.signed ? position : { kind: "eitherEnd", position };
}

/** The position an argument gives; unknown when another argument can change what it is made of. */
function positionOf(b: Builder, position: HirExpr, args: readonly HirExpr[]): IndexExpr {
  return args.some((other) => other !== position && mayWrite(other)) ? SOMEWHERE : elementNow(b, position);
}

// ------------------------------------------------------------------------------------
// In place
// ------------------------------------------------------------------------------------

/** Evaluates the array and the other arguments of an in-place operation. */
function target(b: Builder, expr: HirIntrinsicExpr, skip: HirExpr | null = null): Ref {
  const [array = bug(`${expr.op} has no array`), ...others] = expr.args;
  const place = lowerWhile(b, array, others);
  for (const other of others) if (other !== skip) consume(b, other);
  return place;
}

function insert(b: Builder, expr: HirIntrinsicExpr, edit: Edit, at: IndexExpr, value: HirExpr): null {
  const { span } = expr;
  const array = target(b, expr, value);
  const src = lowerExpr(b, value);
  // The value is read before the elements move.
  const held = src === null ? null : copyOf(b, src, value.ty, value.span, "stored");
  b.emit({ kind: "edit", span, array, edit, result: null });
  if (held !== null) b.emit({ kind: "store", span, dst: elementOf(array, at), src: held, origin: "stored", scalar: false, fill: false, init: true });
  return null;
}

function remove(b: Builder, expr: HirIntrinsicExpr, edit: Edit): Ref | null {
  const array = target(b, expr);
  const result = b.holdsObjects(expr.ty) ? b.temporary(expr.ty) : null;
  b.emit({ kind: "edit", span: expr.span, array, edit, result });
  if (result === null) return null;
  return b.local(result);
}

/** `xs.splice(start, count, ...items)`; the items are an array. */
function splice(b: Builder, expr: HirIntrinsicExpr, items: HirExpr): Ref | null {
  const { span, args } = expr;
  const array = target(b, expr, items);
  const src = lowerExpr(b, items);
  const [, start = bug("splice has no start"), count = bug("splice has no count")] = args;
  const at = fromEitherEnd(b, start, positionOf(b, start, args));
  const held = src === null ? null : copyOf(b, src, items.ty, items.span, "stored");
  const result = b.temporary(expr.ty);
  const inserted = items.kind === "array" && items.parts.every((part) => part.kind === "item") ? items.parts.length : null;
  b.emit({ kind: "edit", span, array, edit: { kind: "remove", at, count: counted(count), inserted, range: true }, result });
  if (held !== null && b.holdsObjects(elementType(b, items.ty))) b.emit({ kind: "store", span, dst: elementOf(array), src: elementOf(held), origin: "stored", scalar: false, fill: false, init: true });
  return b.local(result);
}

/** Several elements get the one object: some element gets it, and some other one is a second name of that. */
function fillWith(b: Builder, array: Ref, src: Ref, span: Span, init: boolean): void {
  for (const from of [src, elementOf(array)]) b.emit({ kind: "store", span, dst: elementOf(array), src: from, origin: "filled", scalar: false, fill: false, init });
}

/** Elements get new values and none moves. An element `fillRange` writes is a copy of its own; a copied one is shared. */
function overwrite(b: Builder, expr: HirIntrinsicExpr): null {
  const { op, span, args } = expr;
  if (op === "arr.fillRangeShared") {
    const value = args[3] ?? bug("a fill has no value");
    if (b.holdsObjects(value.ty)) {
      const array = target(b, expr, value);
      const src = lowerExpr(b, value);
      if (src !== null) fillWith(b, array, copyOf(b, src, value.ty, value.span, "stored"), span, false);
      return null;
    }
  }
  const source = op === "arr.copyRange" ? args[2] : op === "arr.copyRect" ? args[3] : undefined;
  const array = target(b, expr, source ?? null);
  const src = source === undefined ? null : lowerExpr(b, source);
  const objects = b.holdsObjects(elementType(b, (args[0] ?? bug("no array")).ty));
  const held = src === null || source === undefined ? null : copyOf(b, src, source.ty, span, "copied");
  b.emit({ kind: "store", span, dst: elementOf(array), src: held === null || !objects ? null : elementOf(held), origin: "copied", scalar: !objects, fill: false, init: false });
  return null;
}

function sort(b: Builder, expr: HirIntrinsicExpr): null {
  const { span, args } = expr;
  const elements = b.iterate(args[0] ?? bug("sort has no array"), span, true);
  if (args[1] !== undefined) {
    const held = elements.array.root.kind === "local" ? elements.array.root.local : bug("a held array has no temporary");
    b.emit({ kind: "sorting", span, array: held, begins: true });
    b.loop(() => void runCallback(b, expr, 1, comparatorArgs(b, expr, elements.array)));
    b.emit({ kind: "sorting", span, array: held, begins: false });
  }
  b.emit({ kind: "edit", span, array: elements.array, edit: { kind: "permute" }, result: null });
  return null;
}

// ------------------------------------------------------------------------------------
// Callbacks
// ------------------------------------------------------------------------------------

/** One round per element. `body` can leave the loop with a jump to the block it gets. */
function each(b: Builder, expr: HirIntrinsicExpr, body: (elements: Elements, end: number) => void, backwards = false): void {
  const elements = b.iterate(expr.args[0] ?? bug(`${expr.op} has no array`), expr.span, backwards);
  b.loop((end) => {
    elements.test();
    body(elements, end);
    elements.advance();
  });
}

/** The current element, which is used after the callback has run. Null when it holds no object. */
function heldElement(b: Builder, expr: HirIntrinsicExpr, elements: Elements): Ref | null {
  const elem = elementType(b, (expr.args[0] ?? bug(`${expr.op} has no array`)).ty);
  if (!b.holdsObjects(elem)) return null;
  const visited = b.temporary(elem);
  b.emit({ kind: "hold", span: expr.span, local: visited, place: elements.current });
  return b.local(visited);
}

/** `(element, index, array)`. */
function elementArgs(b: Builder, expr: HirIntrinsicExpr, elements: Elements): readonly CallbackArg[] {
  const array = expr.args[0] ?? bug(`${expr.op} has no array`);
  const elem = elementType(b, array.ty);
  return [
    { ref: b.holdsObjects(elem) ? elements.current : null, ty: elem },
    { ref: null, ty: b.types.i32, index: elements.counter },
    { ref: elements.array, ty: array.ty },
  ];
}

/**
 * The two elements of a comparison. Their positions are not known and differ, which is
 * `p` and `p + 1` for a `p` without a value: an element is never compared with itself. The
 * order of the two says nothing, since a comparator cannot use the array.
 */
function comparatorArgs(b: Builder, expr: HirIntrinsicExpr, array: Ref): readonly CallbackArg[] {
  const elem = elementType(b, (expr.args[0] ?? bug("a sort has no array")).ty);
  if (!b.holdsObjects(elem)) return [{ ref: null, ty: elem }, { ref: null, ty: elem }];
  const position = b.temporary(b.types.i32);
  b.setIndex(position, SOMEWHERE, expr.span);
  const side = (offset: number): CallbackArg => ({ ref: elementOf(array, { kind: "affine", base: position, offset }), ty: elem });
  return [side(0), side(1)];
}

/** Runs the callback once. Gives what it returns, or null when that holds no object. */
function runCallback(b: Builder, expr: HirIntrinsicExpr, position: number, args: readonly CallbackArg[], accumulator: LocalId | null = null): Ref | null {
  const callback = expr.args[position] ?? bug(`${expr.op} has no callback`);
  const fn = b.types.get(callback.ty);
  if (fn.kind !== "fn") return bug("a callback is not a function");
  const callee = b.closures.callback(expr.id, position);
  const given = args.slice(0, fn.params.length);
  if (callee.kind !== "inline") return callWith(b, expr.id, callee, given, callback, fn.ret, expr.span);
  const def = b.program.defs.get(callee.def);
  if (def.kind !== "fn") return bug("an inline callback is not a function");
  bindParams(b, def, given, accumulator, expr.span);
  const result = b.holdsObjects(fn.ret) ? b.temporary(fn.ret) : null;
  b.inlined(def, result);
  return result === null ? null : b.local(result);
}

function bindParams(b: Builder, def: HirFnDef, args: readonly CallbackArg[], accumulator: LocalId | null, span: Span): void {
  def.params.forEach(({ local }, i) => {
    // The accumulator is the parameter itself: it keeps its value from one round to the next.
    if (local === accumulator) return;
    const arg = args[i];
    if (arg === undefined || (arg.ref === null && arg.index === undefined)) return b.emit({ kind: "fresh", span, local });
    if (arg.ref !== null) b.emit({ kind: "bind", span: b.program.locals.get(local).span, local, src: arg.ref });
    else if (arg.index !== undefined) b.setIndex(local, arg.index, span);
  });
}

/** `map`, `flatMap` and `generate`: an array of what the callback returns. */
function build(b: Builder, expr: HirIntrinsicExpr): Ref {
  const { op, span } = expr;
  const out = b.fresh(expr.ty, span);
  const elem = elementType(b, expr.ty);
  const keep = (value: Ref | null, at: IndexExpr): void => {
    if (value === null || !b.holdsObjects(elem)) return;
    if (op === "arr.flatMap") copyElements(b, out, value, elem, span, "copied");
    else initialise(b, out, { kind: "elem", index: at }, value, span);
  };
  if (op !== "arr.generate") {
    each(b, expr, (elements) => keep(runCallback(b, expr, 1, elementArgs(b, expr, elements)), elements.counter));
    return out;
  }
  consume(b, expr.args[0] ?? bug("generate has no count"));
  const counter = b.temporary(b.types.i32);
  const at: IndexExpr = { kind: "affine", base: counter, offset: 0 };
  b.setIndex(counter, FIRST, span);
  b.loop(() => {
    keep(runCallback(b, expr, 1, [{ ref: null, ty: b.types.unit }, { ref: null, ty: b.types.i32, index: at }]), at);
    b.setIndex(counter, { ...at, offset: 1 }, span);
  });
  return out;
}

/** The element the callback accepts, in its place. */
function find(b: Builder, expr: HirIntrinsicExpr, backwards: boolean): Ref | null {
  const { span } = expr;
  const found = b.temporary(expr.ty);
  b.emit({ kind: "fresh", span, local: found });
  each(
    b,
    expr,
    (elements, end) => {
      const visited = heldElement(b, expr, elements);
      runCallback(b, expr, 1, elementArgs(b, expr, elements));
      b.branch(
        () => {
          if (visited !== null) b.emit({ kind: "hold", span, local: found, place: { ...visited, lifted: isLifted(b, expr) } });
          b.jump(end);
        },
        () => {},
      );
    },
    backwards,
  );
  return b.holdsObjects(expr.ty) ? { ...b.local(found), exprs: [expr.id] } : null;
}

/** The accumulator is a variable: it starts with the initial value and gets what each round returns. */
function reduce(b: Builder, expr: HirIntrinsicExpr, backwards: boolean): Ref | null {
  const { span, args } = expr;
  const initial = args[2] ?? bug(`${expr.op} has no initial value`);
  const objects = b.holdsObjects(expr.ty);
  const callee = b.closures.callback(expr.id, 1);
  const def = callee.kind === "inline" ? b.program.defs.get(callee.def) : null;
  const param = def?.kind === "fn" ? def.params[0]?.local : undefined;
  const accumulator = param ?? b.temporary(expr.ty);
  const array = args[0] ?? bug(`${expr.op} has no array`);
  const elements = b.iterate(array, span, backwards);
  const start = lowerExpr(b, initial);
  const set = (src: Ref | null, at: Span): void => b.emit(src === null ? { kind: "fresh", span: at, local: accumulator } : { kind: "copy", span: at, local: accumulator, src, origin: "initialised", hasDefault: false });
  set(start, initial.span);
  b.loop(() => {
    elements.test();
    if (!objects && param !== undefined) b.emit({ kind: "fresh", span, local: param });
    const own: CallbackArg = { ref: objects ? { ...b.local(accumulator), lifted: false } : null, ty: expr.ty };
    const next = runCallback(b, expr, 1, [own, ...elementArgs(b, expr, elements)], param ?? null);
    if (objects) set(next, span);
    elements.advance();
  });
  return objects ? b.local(accumulator) : null;
}
