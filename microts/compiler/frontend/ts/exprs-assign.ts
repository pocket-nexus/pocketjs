// Assignments: `=`, `op=`, `++` and `--`.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import { bug } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import { ABSENCES, absencesOf, withAbsences } from "../../types/absence.ts";
import { isInteger, isNumeric } from "../../types/ty.ts";
import { answeredByType, withoutAbsences } from "./absence.ts";
import { accessorType, callAccessor, isStaticAccessor } from "./calls.ts";
import { coerceTo, fallbackOf } from "./coerce.ts";
import { truthiness } from "./conditions.ts";
import type { FnContext } from "./context.ts";
import { check, lowerExpr, synth } from "./dispatch.ts";
import { lowerTupleLiteral } from "./exprs-array.ts";
import type { AccessorEntity } from "./entities.ts";
import { drop, isError, isOption, type NamedAccess, presentType, skipParens } from "./exprs-kit.ts";
import { type Arithmetic, applies, arithmetic, arithmeticOf, displayed, operationOf } from "./exprs-operators.ts";
import { lowerUnused } from "./exprs-logical.ts";
import { narrowTo } from "./narrow.ts";
import { constantOf, literalsAs, lowerConstant, reportMismatch, toNumber } from "./numeric.ts";
import { assignPattern } from "./patterns.ts";
import { accessorOf, assignLength, isLengthOfArray, lowerPlace, rejectLength, skipTargetWrappers } from "./places.ts";
import { type Reader, readerOf, runsCode, targetReader } from "./reread.ts";
import { roundedTo } from "./rounding.ts";
import { resolve } from "./resolve.ts";

/** A target that is read and written. Either `place` or `again` is used, once. */
interface Target {
  /** The type of the value the target holds when it is read here. */
  readonly ty: TyId;
  /** The target of an operator of HIR. Null for a property with accessors. */
  readonly place: HirExpr | null;
  /** The value, and then a store, for an operation HIR has no assignment for. Each is called once. */
  again(): { readonly read: () => HirExpr; readonly write: (value: HirExpr) => HirExpr };
}

/** A property with accessors as a target. */
interface AccessorTarget {
  readonly accessor: AccessorEntity;
  readonly node: NamedAccess;
}

export function lowerAssignment(cx: FnContext, node: ts.BinaryExpression, expected: TyId | null): HirExpr {
  const { types } = cx;
  const { kind } = node.operatorToken;
  const target = skipParens(node.left);
  if (ts.isArrayLiteralExpression(target) || ts.isObjectLiteralExpression(target)) return lowerDestructuring(cx, node, target, expected);
  return cx.sequence(cx.span(node), () => {
    if (isLengthOfArray(cx, target)) return lowerLength(cx, node, target, expected);
    if (kind === ts.SyntaxKind.EqualsToken) return lowerSet(cx, node, expected);
    const operator = arithmeticOf(kind);
    if (operator === null) return lowerLogicalAssignment(cx, node, expected);
    const to = targetOf(cx, node.left, { repeatable: !runsCode(node.right), isDropped: expected === cx.types.unit });
    return to === null ? withoutTarget(cx, node) : lowerCompound(cx, node, operator, to);
  });
}

/** The target was reported. The value can have problems of its own; the checker's type of the target stands in for the type it has to have. */
function withoutTarget(cx: FnContext, node: ts.BinaryExpression): HirExpr {
  lowerExpr(cx, node.right, cx.inScope((lowering) => lowering.lowerDecided(cx.tsType(node.left))));
  return cx.poisoned(node);
}

/** `xs.length = 0`, whose value is the length. */
function lowerLength(cx: FnContext, node: ts.BinaryExpression, target: NamedAccess, expected: TyId | null): HirExpr {
  const { types, hir } = cx;
  if (node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return rejectLength(cx, target);
  const cleared = assignLength(cx, target, check(cx, node.right, types.i32));
  if (isError(cx, cleared) || expected === types.unit) return cleared;
  cx.emit(hir.exprStmt(cleared));
  return hir.int(0n, types.i32, cx.span(node));
}

// ------------------------------------------------------------------------------------
// `=`
// ------------------------------------------------------------------------------------

function lowerSet(cx: FnContext, node: ts.BinaryExpression, expected: TyId | null): HirExpr {
  const { types, hir } = cx;
  const isDropped = expected === types.unit;
  const property = accessorOf(cx, node.left);
  if (property !== null) {
    const ty = accessorType(cx, property.accessor, node);
    const object = receiverOf(cx, property, !runsCode(node.right));
    const value = ty === null ? synth(cx, node.right) : check(cx, node.right, ty);
    return storeProperty(cx, property, object(), value, isDropped);
  }
  const place = lowerPlace(cx, node.left);
  if (place === null) return withoutTarget(cx, node);
  const value = check(cx, node.right, place.ty);
  if (isError(cx, value)) return value;
  const stored = hir.assign(place, "set", value, cx.span(node));
  return isDropped || !isOption(cx, place.ty) ? stored : narrowTo(cx, stored, cx.tsType(node), node);
}

/** The object of a property with accessors, for each call of one. Nothing for a static property. */
function receiverOf(cx: FnContext, { accessor, node }: AccessorTarget, repeatable: boolean): () => HirExpr | null {
  return isStaticAccessor(accessor) ? () => null : readerOf(cx, synth(cx, node.expression), repeatable, "target");
}

/** Calls the setter. The value of the assignment is the value that is stored, which the setter does not change. */
function storeProperty(cx: FnContext, { accessor, node }: AccessorTarget, object: HirExpr | null, value: HirExpr, isDropped: boolean): HirExpr {
  const { hir } = cx;
  if (isDropped || isError(cx, value)) return callAccessor(cx, accessor, node, { set: value }, object);
  const held = cx.temp(value, "value");
  cx.emit(hir.exprStmt(callAccessor(cx, accessor, node, { set: hir.localRef(held, value.span) }, object)));
  return hir.localRef(held, value.span);
}

/** `[a, b] = [b, a]`, `({ x } = point)`. The items of an array literal take the types of their targets. */
function lowerDestructuring(cx: FnContext, node: ts.BinaryExpression, target: ts.ArrayLiteralExpression | ts.ObjectLiteralExpression, expected: TyId | null): HirExpr {
  const source = skipParens(node.right);
  const isPairwise = ts.isArrayLiteralExpression(target) && ts.isArrayLiteralExpression(source) && !source.elements.some(ts.isSpreadElement);
  const value = isPairwise ? lowerTupleLiteral(cx, source, target.elements.map((element) => typeOfTarget(cx, element))) : synth(cx, node.right);
  return isError(cx, value) ? value : assignPattern(cx, target, value, expected === cx.types.unit);
}

/** The type of a target inside a pattern, for the literal that is stored in it. */
function typeOfTarget(cx: FnContext, node: ts.Expression): TyId | null {
  const target = skipTargetWrappers(ts.isBinaryExpression(node) ? node.left : node);
  if (ts.isIdentifier(target)) {
    const to = resolve(cx, target);
    return to.kind === "local" ? cx.hir.localInfo(to.local).ty : to.kind === "global" ? cx.hir.globalRef(to.def, cx.span(target)).ty : null;
  }
  const isMember = ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target);
  return isMember ? cx.inScope((lowering) => lowering.lowerDecided(cx.tsType(target))) : null;
}

// ------------------------------------------------------------------------------------
// Targets that are read and written
// ------------------------------------------------------------------------------------

interface TargetUse {
  /** Nothing runs between the read and the write that changes which place the target names. */
  readonly repeatable: boolean;
  /** The value that is stored is not used. */
  readonly isDropped: boolean;
}

function targetOf(cx: FnContext, node: ts.Expression, { repeatable, isDropped }: TargetUse): Target | null {
  const { types, hir } = cx;
  const property = accessorOf(cx, node);
  if (property !== null) {
    const { accessor, node: at } = property;
    const object = receiverOf(cx, property, repeatable);
    const value = callAccessor(cx, accessor, at, "get", object());
    if (isError(cx, value)) return null;
    const write = (next: HirExpr): HirExpr => storeProperty(cx, property, object(), next, isDropped);
    return { ty: value.ty, place: null, again: () => ({ read: () => value, write }) };
  }
  const place = lowerPlace(cx, node);
  if (place === null) return null;
  // The checker has found the value to be present, or the author says so with `!`.
  const proof = ts.isNonNullExpression(skipParens(node)) ? "assert" : "flow";
  const present = isOption(cx, place.ty) ? withoutAbsences(cx, place, ABSENCES, proof) : place;
  return {
    ty: present.ty,
    place: present,
    again: () => {
      const again = placeAgain(cx, present, repeatable);
      return { read: () => asRead(cx, again()), write: (value) => hir.assign(again(), "set", coerceTo(cx, value, types.get(present.ty).kind === "error" ? value.ty : present.ty, node), cx.span(node)) };
    },
  };
}

function placeAgain(cx: FnContext, place: HirExpr, repeatable: boolean): Reader {
  return targetReader(cx, place, repeatable) ?? bug("a target is no place");
}

/** A target as a value. An element that is read can be absent, which `xs[i]! += 1` rules out. */
function asRead(cx: FnContext, place: HirExpr): HirExpr {
  const read = elementRead(cx, place);
  return read.ty === place.ty ? read : cx.hir.narrow("some", "assert", read, place.ty);
}

/** The place with the type it has as a value: an element can be absent. */
function elementRead(cx: FnContext, place: HirExpr): HirExpr {
  return place.kind === "index" ? cx.hir.index(place.object, place.index, place.span) : place;
}

// ------------------------------------------------------------------------------------
// `op=`
// ------------------------------------------------------------------------------------

function lowerCompound(cx: FnContext, node: ts.BinaryExpression, operator: Arithmetic, to: Target): HirExpr {
  const { types, hir } = cx;
  const span = cx.span(node);
  const held = types.get(to.ty);
  const isText = (cx.tsType(node).flags & ts.TypeFlags.StringLike) !== 0;
  if (operator === "+" && isText) {
    const value = displayed(cx, synth(cx, node.right), node.right);
    if (isError(cx, value)) return value;
    if (to.place !== null && to.ty === types.str) return hir.assign(to.place, "concat", value, span);
    const { read, write } = to.again();
    const text = hir.template([{ kind: "expr", value: displayed(cx, read(), node.left) }, { kind: "expr", value }], span);
    return write(coerceTo(cx, text, to.ty, node));
  }
  // `1 / 2` on two integers is no integer.
  if (operator === "/" && isInteger(held)) {
    lowerExpr(cx, node.right, null);
    const name = cx.program.typeText(to.ty);
    cx.error("MT2003", node, `\`/\` of two ${name} yields a float, and the target holds ${name}`, {
      help: `divide whole numbers with \`idiv\`: \`${node.left.getText()} = idiv(${node.left.getText()}, ${node.right.getText()})\``,
    });
    return cx.poisoned(node);
  }
  const isNumber = isNumeric(held);
  const base = numberType(cx, to.ty);
  const constant = constantOf(node.right);
  const value = constant !== null && base !== null ? lowerConstant(cx, node.right, constant, base) : lowerExpr(cx, node.right, base);
  return update(cx, node, operator, to, value, isNumber);
}

/** The number type the value has in an operation. */
function numberType(cx: FnContext, ty: TyId): TyId | null {
  const { types } = cx;
  const found = types.get(ty);
  return isNumeric(found) ? ty : found.kind === "newtype" ? numberType(cx, types.newtype(found.def).base) : null;
}

/** Stores `target operator value`. */
function update(cx: FnContext, at: ts.Expression, operator: Arithmetic, to: Target, value: HirExpr, isNumber: boolean): HirExpr {
  const { types, hir, program } = cx;
  if (isError(cx, value) || to.ty === types.error) return isError(cx, value) ? value : cx.poisoned(at);
  const hasOperation = operator !== "**" && !(operator === "%" && isInteger(types.get(to.ty)));
  if (!isNumber || !hasOperation || to.place === null) {
    const { read, write } = to.again();
    const result = arithmetic(cx, operator, read(), value, at);
    return isError(cx, result) ? result : write(coerceTo(cx, result, to.ty, at));
  }
  const number = toNumber(cx, value);
  const operand = number === null ? null : (roundedTo(cx, number, to.ty) ?? literalsAs(cx, value, to.ty) ?? number);
  if (operand === null) return cx.unsupported(at, `\`${operator}=\` with a value of type ${program.typeText(value.ty)}`);
  if (operand.ty !== to.ty) return reportMismatch(cx, at, `the target of \`${operator}=\` holds ${program.typeText(to.ty)} and the value is ${program.typeText(operand.ty)}`, to.ty);
  return applies(cx, operator, to.ty, operand, at) ?? hir.assign(to.place, operationOf(operator), operand, cx.span(at));
}

/** `++` and `--`. The old value is kept where a postfix form is used for it. */
export function lowerUpdate(cx: FnContext, node: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression, expected: TyId | null): HirExpr {
  const { types, hir, program } = cx;
  const span = cx.span(node);
  const operator = node.operator === ts.SyntaxKind.PlusPlusToken ? "+" : "-";
  return cx.sequence(span, () => {
    const isDropped = expected === types.unit || ts.isPostfixUnaryExpression(node);
    const to = targetOf(cx, node.operand, { repeatable: true, isDropped });
    if (to === null) return cx.poisoned(node);
    const base = numberType(cx, to.ty);
    if (base === null) return to.ty === types.error ? cx.poisoned(node) : cx.unsupported(node, `\`${operator}${operator}\` on a value of type ${program.typeText(to.ty)}`);
    const one = lowerConstant(cx, node, { value: 1, exact: 1n, natural: "i32", isBits: false }, base);
    const isNumber = isNumeric(types.get(to.ty));
    if (ts.isPrefixUnaryExpression(node) || expected === types.unit) return update(cx, node, operator, to, one, isNumber);
    const { read, write } = to.again();
    const before = cx.temp(read(), "before");
    const result = arithmetic(cx, operator, hir.localRef(before, span), one, node);
    cx.emit(hir.exprStmt(write(coerceTo(cx, result, to.ty, node))));
    return hir.localRef(before, span);
  });
}

// ------------------------------------------------------------------------------------
// `??=`, `||=`, `&&=`
// ------------------------------------------------------------------------------------

type LogicalOperator = "or" | "and" | "coalesce";

function logicalOf(kind: ts.SyntaxKind): LogicalOperator {
  return kind === ts.SyntaxKind.BarBarEqualsToken ? "or" : kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken ? "and" : "coalesce";
}

/** What a logical assignment does with its target. */
interface LogicalTarget {
  /** The value of the target. It is asked for more than once. */
  readonly read: () => HirExpr;
  /** The type of the value a store takes. Null where the value decides it. */
  readonly stores: TyId | null;
  /** The store, whose value is the value that is stored. */
  readonly write: (value: HirExpr) => HirExpr;
}

/** The right side runs, and the target is written, only where the operator asks for it. */
function lowerLogicalAssignment(cx: FnContext, node: ts.BinaryExpression, expected: TyId | null): HirExpr {
  const { types, hir } = cx;
  const op = logicalOf(node.operatorToken.kind);
  const span = cx.span(node);
  const isDropped = expected === types.unit;
  const property = accessorOf(cx, node.left);
  if (property !== null) {
    const object = receiverOf(cx, property, !runsCode(node.right));
    const value = callAccessor(cx, property.accessor, property.node, "get", object());
    if (isError(cx, value)) return withoutTarget(cx, node);
    // A getter runs once.
    const held = cx.temp(value, "value");
    return lowerLogical(cx, node, op, isDropped, {
      read: () => hir.localRef(held, value.span),
      stores: accessorType(cx, property.accessor, node),
      write: (next) => cx.sequence(span, () => storeProperty(cx, property, object(), next, isDropped)),
    });
  }

  const place = lowerPlace(cx, node.left);
  if (place === null) return withoutTarget(cx, node);
  if (op === "coalesce" && place.kind !== "index") {
    // The target always holds a value; the right side never runs.
    if (answeredByType(cx, place.ty, "either") === false) return lowerUnused(cx, node.right, place.ty) ?? place;
    if (isOption(cx, place.ty)) {
      const value = lowerExpr(cx, node.right, presentType(cx, place.ty));
      if (isError(cx, value)) return value;
      return hir.assign(place, op, fallbackOf(cx, value, place.ty, node.right), span);
    }
  }
  if (op !== "coalesce" && place.ty === types.bool) {
    const value = check(cx, node.right, types.bool);
    return isError(cx, value) ? value : hir.assign(place, op, value, span);
  }
  const again = placeAgain(cx, place, !runsCode(node.right));
  return lowerLogical(cx, node, op, isDropped, {
    read: () => elementRead(cx, again()),
    stores: place.ty,
    write: (value) => hir.assign(again(), "set", value, span),
  });
}

/** The operator as a condition, for a target HIR has no such assignment for. */
function lowerLogical(cx: FnContext, node: ts.BinaryExpression, op: LogicalOperator, isDropped: boolean, { read, stores, write }: LogicalTarget): HirExpr {
  const { types, hir } = cx;
  const span = cx.span(node);
  const found = read();
  if (op === "coalesce" && answeredByType(cx, found.ty, "either") === false) return lowerUnused(cx, node.right, found.ty) ?? found;
  const cond = op === "coalesce" ? hir.unary("isSome", found, span) : truthiness(cx, found, node.left);
  const value = stores === null ? synth(cx, node.right) : check(cx, node.right, stores);
  if (isError(cx, cond) || isError(cx, value)) return isError(cx, cond) ? cond : value;
  const stored = write(value);
  if (isError(cx, stored)) return stored;
  const isKept = op !== "and";
  const kept = isDropped ? hir.unitLit(span) : isKept && isOption(cx, found.ty) ? withoutAbsences(cx, read(), ABSENCES, "flow") : read();
  const written = isDropped ? drop(cx, stored) : stored;
  const ty = isDropped ? types.unit : kept.ty === written.ty ? kept.ty : withAbsences(types, presentType(cx, found.ty), [...absencesOf(types, kept.ty), ...absencesOf(types, written.ty)]);
  const [a, b] = [coerceTo(cx, kept, ty, node), coerceTo(cx, written, ty, node)];
  const result = hir.expr("cond", { cond, then: isKept ? a : b, else: isKept ? b : a }, ty, span);
  return isDropped ? result : narrowTo(cx, result, cx.tsType(node), node);
}
