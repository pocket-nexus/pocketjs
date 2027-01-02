// The methods of arrays.
import ts from "typescript";
import type { IntrinsicId } from "../../hir/intrinsics.ts";
import type { HirArrayPart, HirExpr } from "../../hir/nodes.ts";
import { narrowIsLegal } from "../../hir/verify-coerce.ts";
import type { TyId } from "../../support/ids.ts";
import { isInteger } from "../../types/ty.ts";
import { coerceTo } from "./coerce.ts";
import { check, lowerExpr, synth } from "./dispatch.ts";
import { identity } from "./exprs-equality.ts";
import { toSpread, undeterminedElements } from "./exprs-array.ts";
import { accessedName, isError, isNamedAccess, isTextType, presentType, queryOf, skipParens } from "./exprs-kit.ts";
import type { Handler, LibraryCall } from "./intrinsics-kit.ts";
import { constraintOf } from "./members.ts";
import { builtinOf } from "./intrinsics-convert.ts";
import { narrowedType } from "./narrow.ts";
import { isOpenNumber } from "./numeric.ts";
import { isSettled, readerOf, runsCode } from "./reread.ts";

/** An omitted end or count: every array is shorter. */
const TO_THE_END = 2 ** 31 - 1;

/** The array a method works on, and its element type. */
type OnArray = (call: LibraryCall, array: HirExpr, elem: TyId) => HirExpr;

const read = (run: OnArray): Handler => (call) => onElements(call, call.object(), run);
const change = (run: OnArray): Handler => (call) => call.cx.sequence(call.span, () => onElements(call, call.target(), run));

function onElements(call: LibraryCall, array: HirExpr, run: OnArray): HirExpr {
  const { cx } = call;
  if (isError(cx, array)) return array;
  const elem = cx.types.elementType(constraintOf(cx, array.ty));
  return elem === undefined ? call.reject(`this method on a value of type ${cx.program.typeText(array.ty)}`, "use an array with one element type", call.objectNode) : run(call, array, elem);
}

export const ARRAY_METHODS: ReadonlyMap<string, Handler> = new Map<string, Handler>([
  // Reads
  ["at", read((call, xs, elem) => call.make("arr.at", [xs, call.integer(0)], call.cx.types.option(elem)))],
  ["includes", read((call, xs, elem) => search(call, "arr.includes", xs, elem, call.cx.types.bool))],
  ["indexOf", read((call, xs, elem) => search(call, "arr.indexOf", xs, elem, call.cx.types.i32))],
  ["lastIndexOf", read((call, xs, elem) => search(call, "arr.lastIndexOf", xs, elem, call.cx.types.i32))],
  ["slice", read((call, xs, elem) => call.make("arr.slice", [xs, ...call.integers(0, 2)], call.cx.types.array(elem)))],
  ["concat", (call) => call.cx.sequence(call.span, () => onElements(call, call.object(), concat))],
  ["join", read((call, xs, elem) => hasText(call, elem) ?? call.make("arr.join", [xs, ...(call.args.length > 0 ? [call.text(0)] : [])], call.cx.types.str))],
  ["toString", read((call, xs, elem) => hasText(call, elem) ?? call.make("arr.join", [xs], call.cx.types.str))],
  ["toReversed", read((call, xs, elem) => call.make("arr.toReversed", [xs], call.cx.types.array(elem)))],
  ["toSorted", read((call, xs, elem) => compare(call, elem, (by) => call.make("arr.toSorted", [xs, ...by], call.cx.types.array(elem))))],
  ["with", read((call, xs, elem) => call.make("arr.with", [xs, call.integer(0), call.value(1, elem)], call.cx.types.array(elem)))],
  ["flat", read(flat)],
  ["map", read(map)],
  ["flatMap", read(flatMap)],
  ["filter", read(filter)],
  ["find", read((call, xs, elem) => test(call, "arr.find", xs, elem, call.cx.types.option(elem)))],
  ["findLast", read((call, xs, elem) => test(call, "arr.findLast", xs, elem, call.cx.types.option(elem)))],
  ["findIndex", read((call, xs, elem) => test(call, "arr.findIndex", xs, elem, call.cx.types.i32))],
  ["findLastIndex", read((call, xs, elem) => test(call, "arr.findLastIndex", xs, elem, call.cx.types.i32))],
  ["some", read((call, xs, elem) => test(call, "arr.some", xs, elem, call.cx.types.bool))],
  ["every", read((call, xs, elem) => test(call, "arr.every", xs, elem, call.cx.types.bool))],
  ["forEach", read((call, xs, elem) => call.make("arr.forEach", [xs, call.callback(0, passed(call, xs, elem), call.cx.types.unit)], call.cx.types.unit))],
  ["reduce", read((call, xs, elem) => reduce(call, "arr.reduce", xs, elem))],
  ["reduceRight", read((call, xs, elem) => reduce(call, "arr.reduceRight", xs, elem))],

  // Writes
  ["push", change((call, xs, elem) => add(call, "arr.push", xs, elem))],
  ["unshift", change((call, xs, elem) => add(call, "arr.unshift", xs, elem))],
  ["pop", change((call, xs, elem) => call.make("arr.pop", [xs], call.cx.types.option(elem)))],
  ["shift", change((call, xs, elem) => call.make("arr.shift", [xs], call.cx.types.option(elem)))],
  ["splice", change(splice)],
  ["reverse", change((call, xs) => yieldsTarget(call, xs, (place) => call.make("arr.reverse", [place], call.cx.types.unit)))],
  ["sort", change((call, xs, elem) => compare(call, elem, (by) => yieldsTarget(call, xs, (place) => call.make("arr.sort", [place, ...by], call.cx.types.unit))))],
  ["fill", fill],
]);

/** What to write instead of a method without an intrinsic. */
export const ARRAY_ALTERNATIVES: ReadonlyMap<string, string> = new Map([
  ["entries", "count with `for (let i = 0; i < xs.length; i++)`, or use `forEach((value, index) => …)`"],
  ["keys", "count with `for (let i = 0; i < xs.length; i++)`"],
  ["values", "iterate the array itself: `for (const x of xs)`"],
  ["copyWithin", "use `copyRange` of the standard library"],
  ["toSpliced", "copy the array with `slice()` and call `splice` on the copy"],
  ["toLocaleString", "use `join`"],
]);

function passed(call: LibraryCall, xs: HirExpr, elem: TyId): readonly TyId[] {
  return [elem, call.cx.types.i32, xs.ty];
}

/** A callback that answers a question about each element. */
function test(call: LibraryCall, op: IntrinsicId, xs: HirExpr, elem: TyId, ty: TyId): HirExpr {
  return call.make(op, [xs, call.callback(0, passed(call, xs, elem), call.cx.types.bool)], ty);
}

function search(call: LibraryCall, op: IntrinsicId, xs: HirExpr, elem: TyId, ty: TyId): HirExpr {
  const { cx } = call;
  const [, from] = call.args;
  if (from !== undefined) return call.reject("the second argument of this method", "search a part of the array: `xs.slice(from)`", from);
  if (!queryOf(cx).isComparable(elem) && !isTextType(cx, presentType(cx, elem)) && elem !== cx.types.unit) return identity(cx, call.node, elem, `\`${nameOf(call)}\``);
  return call.make(op, [xs, call.value(0, elem)], ty);
}

function nameOf({ node }: LibraryCall): string {
  const callee = skipParens(node.expression);
  return isNamedAccess(callee) ? accessedName(callee) : callee.getText();
}

/** The report for elements without a text form; null when they have one. */
function hasText(call: LibraryCall, elem: TyId): HirExpr | null {
  const { cx } = call;
  if (queryOf(cx).isDisplayable(elem) || elem === cx.types.never) return null;
  cx.error("MT2013", call.objectNode, `the elements have the type ${cx.program.typeText(elem)}, which has no text form`, { help: "map them to strings or numbers first" });
  return cx.poisoned(call.node);
}

/** The order of `sort`: that of the comparison, or of the texts of the elements. */
function compare(call: LibraryCall, elem: TyId, build: (by: readonly HirExpr[]) => HirExpr): HirExpr {
  if (call.args.length === 0) return hasText(call, elem) ?? build([]);
  const by = call.callback(0, [elem, elem], null);
  return isError(call.cx, by) ? by : build([by]);
}

function concat(call: LibraryCall, xs: HirExpr, elem: TyId): HirExpr {
  const { cx } = call;
  const { types, hir } = cx;
  const ty = types.array(elem);
  if (call.args.length === 0) return call.make("arr.slice", [xs], ty);
  // The arrays are read when the method runs, after the code of the last argument.
  const isHeld = call.args.slice(1).some(runsCode);
  const held = (value: HirExpr): HirExpr => (isHeld && !isSettled(cx, value) && !isError(cx, value) ? hir.localRef(cx.temp(value, "part"), value.span) : value);
  const array = held(xs);
  const values = call.args.map((arg) => {
    if (ts.isSpreadElement(arg)) return call.reject("a spread argument of `concat`", "use `flat()`, or an array literal with spreads", arg);
    const isNested = types.elementType(elem) !== undefined;
    return held(!isNested && isArrayType(call, arg) ? lowerExpr(cx, arg, ty) : check(cx, arg, isNested && isArrayType(call, arg) ? ty : elem));
  });
  return call.args.reduce<HirExpr>((joined, arg, i) => {
    const value = values[i];
    if (value === undefined || isError(cx, joined)) return joined;
    if (isError(cx, value)) return value;
    const other = value.ty === elem ? hir.expr("array", { parts: [{ kind: "item", value }] }, ty, value.span) : types.elementType(value.ty) === elem ? value : coerceTo(cx, value, ty, arg);
    return call.make("arr.concat", [joined, other], ty);
  }, array);
}

function isArrayType({ cx }: LibraryCall, node: ts.Expression): boolean {
  const type = cx.tsType(node);
  return cx.checker.isArrayType(type) || cx.checker.isTupleType(type);
}

function flat(call: LibraryCall, xs: HirExpr, elem: TyId): HirExpr {
  const { types } = call.cx;
  const [depth] = call.args;
  if (depth !== undefined && !(ts.isNumericLiteral(depth) && depth.text === "1")) return call.reject("`flat` with a depth", "call `flat()` once per level", depth);
  const inner = types.elementType(elem);
  return inner === undefined ? call.reject("`flat` of an array whose elements are not all arrays", "remove the call", call.objectNode) : call.make("arr.flat", [xs], types.array(inner));
}

/** The element type the position or the checker gives a new array. Null where the callback decides. */
function resultElement(call: LibraryCall): TyId | null {
  const { cx, node, expected } = call;
  const { types } = cx;
  const [written] = node.typeArguments ?? [];
  if (written !== undefined) return cx.lowerTypeNode(written);
  const wanted = expected === null ? undefined : types.elementType(presentType(cx, expected));
  if (wanted !== undefined) return wanted;
  const decided = cx.inScope((lowering) => lowering.lowerDecided(cx.tsType(node)));
  const own = decided === null ? undefined : types.elementType(decided);
  return own === undefined || own === types.never ? null : own;
}

function resultOf(call: LibraryCall, callback: HirExpr): TyId {
  const fn = call.cx.types.get(callback.ty);
  return fn.kind === "fn" ? fn.ret : call.cx.types.error;
}

function map(call: LibraryCall, xs: HirExpr, elem: TyId): HirExpr {
  const { types } = call.cx;
  const callback = call.callback(0, passed(call, xs, elem), resultElement(call));
  return call.make("arr.map", [xs, callback], types.array(resultOf(call, callback)));
}

function flatMap(call: LibraryCall, xs: HirExpr, elem: TyId): HirExpr {
  const { types } = call.cx;
  const wanted = resultElement(call);
  const callback = call.callback(0, passed(call, xs, elem), wanted === null ? null : types.array(wanted));
  if (isError(call.cx, callback)) return callback;
  const inner = types.elementType(resultOf(call, callback));
  return inner === undefined ? call.reject("`flatMap` with a callback that returns no array", "return an array, or use `map`") : call.make("arr.flatMap", [xs, callback], types.array(inner));
}

/** A callback that is a type predicate gives the result a smaller element type. */
function filter(call: LibraryCall, xs: HirExpr, elem: TyId): HirExpr {
  const { cx, node } = call;
  const { types, checker, hir } = cx;
  const kept = test(call, "arr.filter", xs, elem, types.array(elem));
  const type = cx.tsType(node);
  if (isError(cx, kept) || !checker.isArrayType(type)) return kept;
  // `isArrayType` has established that it is a reference to an array type.
  const [flow] = checker.getTypeArguments(type as ts.TypeReference);
  const left = flow === undefined ? elem : narrowedType(cx, elem, flow, node);
  const ty = types.array(left);
  return left !== elem && narrowIsLegal(types, "map-array", kept.ty, ty) ? hir.narrow("map-array", cx.claims.proofAt(node), kept, ty) : kept;
}

/** The accumulator has the type that is written or known, and otherwise that of the initial value. */
function reduce(call: LibraryCall, op: "arr.reduce" | "arr.reduceRight", xs: HirExpr, elem: TyId): HirExpr {
  const { cx, node, args, expected } = call;
  const { types } = cx;
  const [, initial] = args;
  if (initial === undefined) return call.reject(`\`${nameOf(call)}\` without an initial value`, "pass the value for an empty array as the second argument");
  const [written] = node.typeArguments ?? [];
  const decided = cx.inScope((lowering) => lowering.lowerDecided(cx.checker.getBaseTypeOfLiteralType(cx.tsType(node))));
  const position = expected === null || expected === types.unit ? null : presentType(cx, expected);
  const known = written !== undefined ? cx.lowerTypeNode(written) : (decided ?? position);
  // `reduce((sum, x) => sum + x, 0)`: the constant has the type of the elements.
  const hint = known ?? (isOpenNumber(initial) ? elem : null);
  const first = lowerExpr(cx, initial, hint);
  if (isError(cx, first)) return first;
  const ty = known ?? first.ty;
  const start = coerceTo(cx, first, ty, initial);
  return call.make(op, [xs, call.callback(0, [ty, elem, types.i32, xs.ty], ty), start], ty);
}

// ------------------------------------------------------------------------------------
// Writes
// ------------------------------------------------------------------------------------

/** A method that returns its receiver: a use of the value is a second reference to the place. */
function yieldsTarget(call: LibraryCall, xs: HirExpr, run: (place: HirExpr) => HirExpr): HirExpr {
  if (call.isDropped) return run(xs);
  const again = readerOf(call.cx, xs, !call.args.some(runsCode), "target");
  const changed = run(again());
  if (isError(call.cx, changed)) return changed;
  call.cx.emit(call.cx.hir.exprStmt(changed));
  return again();
}

function add(call: LibraryCall, op: "arr.push" | "arr.unshift", xs: HirExpr, elem: TyId): HirExpr {
  const { cx, args } = call;
  const { types, hir } = cx;
  const ty = call.isDropped ? types.unit : types.i32;
  const [only, second] = args;
  if (only !== undefined && second === undefined && !ts.isSpreadElement(only)) return call.make(op, [xs, call.value(0, elem)], ty);
  const again = readerOf(cx, xs, !call.args.some(runsCode), "target");
  const length = (): HirExpr => call.make("arr.length", [again()], types.i32);
  const isSimple = op === "arr.push" && !args.some(ts.isSpreadElement);
  if (isSimple) {
    // Every argument is evaluated before the first is added.
    const values = args.map((arg) => {
      const value = check(cx, arg, elem);
      return isError(cx, value) || isSettled(cx, value) ? value : hir.localRef(cx.temp(value, "item"), value.span);
    });
    const failed = values.find((value) => isError(cx, value));
    if (failed !== undefined) return failed;
    for (const value of values) cx.emit(hir.exprStmt(call.make(op, [again(), value], types.unit)));
  } else {
    const found = itemsOf(call, 0, elem);
    // The items go behind what the array holds after they are evaluated.
    const isHeld = op === "arr.push" && !isError(cx, found) && args.some(runsCode);
    const items = isHeld ? hir.localRef(cx.temp(found, "items"), found.span) : found;
    const at = op === "arr.push" ? length() : call.int(0);
    const inserted = call.make("arr.splice", [again(), at, call.int(0), items], types.array(elem));
    if (isError(cx, inserted)) return inserted;
    cx.emit(hir.exprStmt(inserted));
  }
  return call.isDropped ? hir.unitLit(call.span) : length();
}

/** The arguments from position `from` on as one array. */
function itemsOf(call: LibraryCall, from: number, elem: TyId): HirExpr {
  const { cx } = call;
  const { types, hir } = cx;
  const parts = call.args.slice(from).map((arg): HirArrayPart => {
    if (!ts.isSpreadElement(arg)) return { kind: "item", value: check(cx, arg, elem) };
    return { kind: "spread", value: toSpread(cx, synth(cx, arg.expression), elem, arg.expression) };
  });
  return parts.find(({ value }) => isError(cx, value))?.value ?? hir.expr("array", { parts }, types.array(elem), call.span);
}

function splice(call: LibraryCall, xs: HirExpr, elem: TyId): HirExpr {
  const { types } = call.cx;
  if (call.args.length === 0) return call.reject("`splice` without arguments", "remove the call");
  if (call.args.slice(0, 2).some(ts.isSpreadElement)) return call.reject("a spread of the position and the count of `splice`", "write both arguments");
  const count = call.args.length > 1 ? call.integer(1) : call.int(TO_THE_END);
  if (call.args.length <= 2) return call.make("arr.removeRange", [xs, call.integer(0), count], types.array(elem));
  return call.make("arr.splice", [xs, call.integer(0), count, itemsOf(call, 2, elem)], types.array(elem));
}

/** `xs.fill(value, start?, end?)`, and `new Array(n).fill(value)`, which makes an array. */
function fill(call: LibraryCall): HirExpr {
  const { cx } = call;
  const { types } = cx;
  const length = lengthOfNew(call);
  if (length !== undefined && call.args.length === 1) {
    const value = call.any(0, resultElement(call));
    const elem = resultElement(call) ?? value.ty;
    const [item] = call.args;
    const stored = item === undefined || isError(cx, value) ? value : coerceTo(cx, value, elem, item);
    return call.make("arr.filledShared", [lengthArgument(call, length), stored], types.array(elem));
  }
  return change((inner, xs, elem) => {
    const again = readerOf(cx, xs, !call.args.some(runsCode), "target");
    const given = inner.value(0, elem);
    const value = isError(cx, given) || isSettled(cx, given) || inner.args.length === 1 ? given : cx.hir.localRef(cx.temp(given, "value"), given.span);
    const start = inner.args.length > 1 ? bound(inner, inner.integer(1), again) : inner.int(0);
    const end = inner.args.length > 2 ? bound(inner, inner.integer(2), again) : inner.int(TO_THE_END);
    return yieldsTarget(inner, again(), () => inner.make("arr.fillRangeShared", [again(), start, end, value], types.unit));
  })(call);
}

/** A negative position counts from the end. */
function bound(call: LibraryCall, at: HirExpr, array: () => HirExpr): HirExpr {
  const { cx } = call;
  const { types, hir } = cx;
  const ty = types.get(at.ty);
  const isPositive = (at.kind === "literal" && at.value.kind === "int" && at.value.value >= 0n) || (isInteger(ty) && (ty.kind === "usize" || !ty.signed));
  if (isError(cx, at) || isPositive) return at;
  if (at.ty !== types.i32) return call.reject("a position of this type that can be negative", "convert it: `i32(…)`");
  const held = cx.temp(at, "at");
  const length = call.make("arr.length", [array()], types.i32);
  const fromEnd = hir.binary("add", length, hir.localRef(held, at.span), at.span);
  const cond = hir.binary("lt", hir.localRef(held, at.span), hir.int(0n, types.i32, at.span), at.span);
  const clipped = call.make("num.max", [fromEnd, call.int(0)], types.i32);
  return hir.expr("cond", { cond, then: clipped, else: hir.localRef(held, at.span) }, types.i32, at.span);
}

/** The argument of `new Array(n)` and `Array(n)`, when the receiver is one. */
function lengthOfNew(call: LibraryCall): ts.Expression | undefined {
  const node = skipParens(call.objectNode);
  if (!ts.isNewExpression(node) && !ts.isCallExpression(node)) return undefined;
  const builtin = builtinOf(call.cx, node.expression);
  return builtin?.kind === "object" && builtin.name === "Array" && node.arguments?.length === 1 ? node.arguments[0] : undefined;
}

function lengthArgument(call: LibraryCall, node: ts.Expression): HirExpr {
  return call.withArguments([node]).integer(0);
}

/** `new Array()` and `new Array(1, 2)`: an array literal in another form. */
export function newArray(call: LibraryCall): HirExpr {
  const { cx, node } = call;
  if (call.args.length === 1) return call.reject("an array of a length without elements", "use `new Array(n).fill(value)`, or `Array.from({ length: n }, (_, i) => …)`");
  if (call.args.length > 1) return call.reject("`new Array` with elements", "write an array literal: `[…]`");
  const elem = resultElement(call);
  return elem === null ? undeterminedElements(cx, node) : cx.hir.expr("array", { parts: [] }, cx.types.array(elem), call.span);
}
