// Verifier cases for the typing rules of statements and core expressions.

import type { HirArrayPart, HirAssignOp, HirBinaryOp, HirExpr, HirObjectPart } from "../../../microts/compiler/hir/nodes.ts";
import type { LocalId, TyId } from "../../../microts/compiler/support/ids.ts";
import { field, literals, object, optional, variant } from "../types/helpers.ts";
import { type FnKit, Kit, SPAN } from "./kit.ts";
import { bodyCase, exprCase, inFn, type RuleCase } from "./verify-kit.ts";

const nothing = (): void => {};
const str = (k: Kit): HirExpr => k.str("a");
const bool = (k: Kit): HirExpr => k.b.bool(true, SPAN);
const none = (k: Kit, inner: TyId = k.t.i32): HirExpr => k.b.none(k.t.option(inner), SPAN);

function binary(k: Kit, op: HirBinaryOp, left: HirExpr, right: HirExpr, ty: TyId): HirExpr {
  return k.b.expr("binary", { op, left, right }, ty, SPAN);
}

function array(k: Kit, parts: readonly HirArrayPart[], ty: TyId): HirExpr {
  return k.b.expr("array", { parts }, ty, SPAN);
}

const item = (value: HirExpr): HirArrayPart => ({ kind: "item", value });
const ints = (k: Kit, ...values: number[]): HirExpr => array(k, values.map((v) => item(k.i32(v))), k.t.array(k.t.i32));
const fixed = (k: Kit, ...values: number[]): HirExpr => array(k, values.map((v) => item(k.i32(v))), k.t.fixed(k.t.i32, values.length));

/** `{ x: i32; name?: string }` */
function point(k: Kit, parts: readonly HirObjectPart[] = [set("x", k.i32(1))], ty?: TyId): HirExpr {
  const shape = k.t.internShape([field("x", k.t.i32), optional("name", k.t.str)], { name: "Point" });
  return k.b.expr("object", { shape, parts }, ty ?? k.t.object(shape), SPAN);
}

/** A push to the array a computed holds. */
function pushTo(f: FnKit, k: Kit, access: "read" | "readwrite"): HirExpr {
  const ty = k.t.array(k.t.i32);
  const get = f.arrow("get", [], ty, () => ints(k));
  const store = access === "read" ? null : f.lambda("store", { params: [["value", ty]] }, nothing);
  const ref = k.b.expr("vue.computed", { get, set: store }, k.t.cell(ty, access, "vue-computed"), SPAN);
  const value = k.b.expr("vue.refValue", { ref }, ty, SPAN);
  return k.b.expr("intrinsic", { op: "arr.push", typeArgs: [], args: [value, k.i32(1)] }, k.t.i32, SPAN);
}

const set = (name: string, value: HirExpr): HirObjectPart => ({ kind: "field", name, value, span: SPAN });
const spread = (value: HirExpr): HirObjectPart => ({ kind: "spread", value, span: SPAN });
const prop = (k: Kit, target: HirExpr, name: string, ty: TyId): HirExpr => k.b.expr("field", { object: target, name }, ty, SPAN);

/** A value of the union `{ kind: "circle", size: i32 } | { kind: "label", size: i32, text: string }`. */
function figure(k: Kit): HirExpr {
  const members = [variant(k.t, "circle", field("size", k.t.i32)), variant(k.t, "label", field("size", k.t.i32), field("text", k.t.str))];
  const union = k.t.unionOf(k.t.internUnion("kind", members));
  const shape = k.t.internShape([field("kind", literals(k.t, "circle")), field("size", k.t.i32)]);
  const circle = k.b.expr("object", { shape, parts: [set("kind", k.b.enumLit(k.t.internEnum(["circle"]), "circle", SPAN)), set("size", k.i32(1))] }, k.t.object(shape), SPAN);
  return k.b.coerce("variant-to-union", circle, union);
}

/** A value of the union `{ ok: true } | { ok: false }`. */
function result(k: Kit): HirExpr {
  const literal = (value: boolean) => k.t.internEnum([value]);
  const member = (value: boolean) => k.t.internShape([field("ok", k.t.enumOf(literal(value)))]);
  const union = k.t.unionOf(k.t.internUnion("ok", [true, false].map((tag) => ({ tag, shape: member(tag) }))));
  const success = k.b.expr("object", { shape: member(true), parts: [set("ok", k.b.expr("enumLit", { def: literal(true), variant: 0 }, k.t.enumOf(literal(true)), SPAN))] }, k.t.object(member(true)), SPAN);
  return k.b.coerce("variant-to-union", success, union);
}

const index = (k: Kit, target: HirExpr, at: HirExpr, ty: TyId): HirExpr => k.b.expr("index", { object: target, index: at }, ty, SPAN);

/** `{ on: 1, off: value }[key]` with a key of the enum of `keys`. */
function keyed(k: Kit, keys: readonly string[], value: HirExpr = k.i32(0), key: HirExpr = k.b.enumLit(k.t.internEnum(keys), "on", SPAN)): HirExpr {
  const shape = k.t.internShape([field("on", k.t.i32), field("off", value.ty)]);
  const table = k.b.expr("object", { shape, parts: [set("on", k.i32(1)), set("off", value)] }, k.t.object(shape), SPAN);
  return k.b.expr("keyedField", { object: table, key }, k.t.i32, SPAN);
}

const assign = (k: Kit, place: HirExpr, op: HirAssignOp, value: HirExpr, ty = place.ty): HirExpr => k.b.expr("assign", { place, op, value }, ty, SPAN);
const variable = (k: Kit, f: FnKit, init: HirExpr): HirExpr => k.local(f.var("v", init));
const list = (k: Kit): HirExpr => k.b.expr("array", { parts: [{ kind: "item", value: k.i32(1) }] }, k.t.array(k.t.i32), SPAN);
/** A variable of a newtype over an array, at the type of the array. */
function baseOf(k: Kit, f: FnKit): HirExpr {
  const row = k.t.newtypeOf(k.t.internNewtype("Row", k.t.array(k.t.i32)));
  return k.b.coerce("newtype-unwrap", variable(k, f, k.b.coerce("newtype-wrap", list(k), row)), k.t.array(k.t.i32));
}

function optChain(k: Kit, f: FnKit, binderTy: TyId, body: (binder: LocalId) => HirExpr, ty: TyId): HirExpr {
  const binder = f.local("it", binderTy, "binder");
  return k.b.expr("optChain", { base: none(k), binder, body: body(binder) }, ty, SPAN);
}

const ifStmt = (f: FnKit, k: Kit, cond: HirExpr): void => f.add(k.b.stmt("if", { cond, then: f.block(nothing), else: null }, SPAN));
const forOf = (f: FnKit, k: Kit, iterable: HirExpr, ty: TyId): void => f.add(k.b.stmt("forOf", { binder: f.local("x", ty, "binder"), iterable, body: f.block(nothing) }, SPAN));

/** A call of `helper(x: i32): i32`. */
const call = (args: (k: Kit) => HirExpr[], ty: (k: Kit) => TyId = (k) => k.t.i32) => () =>
  inFn((_, k, m) => {
    const helper = m.fn("helper", { params: [["x", k.t.i32]], ret: k.t.i32 }, (g, x) => g.return(k.local(x)));
    return k.b.expr("call", { callee: k.fnRef(helper), args: args(k) }, ty(k), SPAN);
  });

export const typingCases: readonly RuleCase[] = [
  bodyCase("condition", "an if tests a number", (f, k) => ifStmt(f, k, bool(k)), (f, k) => ifStmt(f, k, k.i32(1))),
  exprCase(
    "condition",
    "a conditional expression tests a number",
    (k) => k.b.expr("cond", { cond: bool(k), then: k.i32(1), else: k.i32(2) }, k.t.i32, SPAN),
    (k) => k.b.expr("cond", { cond: k.i32(0), then: k.i32(1), else: k.i32(2) }, k.t.i32, SPAN),
  ),
  bodyCase("let-type", "the initialiser has another type", (f, k) => void f.const("x", k.i32(1)), (f, k) => f.add(k.b.let(f.local("x", k.t.i32, "let"), str(k), SPAN))),
  bodyCase("for-of", "the iterable is a number", (f, k) => forOf(f, k, ints(k, 1), k.t.i32), (f, k) => forOf(f, k, k.i32(3), k.t.i32)),
  bodyCase("for-of", "the variable has another type", (f, k) => forOf(f, k, fixed(k, 1, 2), k.t.i32), (f, k) => forOf(f, k, ints(k, 1), k.t.str)),
  bodyCase("throw-value", "an object is thrown", (f, k) => f.add(k.b.stmt("throw", { value: str(k) }, SPAN)), (f, k) => f.add(k.b.stmt("throw", { value: point(k) }, SPAN))),

  exprCase("literal-type", "an integer literal is a string", (k) => k.b.int(7n, k.t.newtypeOf(k.t.internNewtype("Color", k.t.u32, "color")), SPAN), (k) => k.b.int(7n, k.t.str, SPAN)),
  exprCase("literal-type", "an absent value is no option", (k) => none(k), (k) => k.b.literal({ kind: "none" }, k.t.i32, SPAN)),
  exprCase("literal-type", "a string literal is a number", (k) => k.b.literal({ kind: "str", value: "a" }, k.t.cap(k.t.str, 4), SPAN), (k) => k.b.literal({ kind: "str", value: "a" }, k.t.f64, SPAN)),
  exprCase("literal-range", "the value does not fit", (k) => k.b.int(255n, k.t.u8, SPAN), (k) => k.b.int(256n, k.t.u8, SPAN)),
  exprCase(
    "enum-lit",
    "the variant does not exist",
    (k) => k.b.enumLit(k.t.internEnum(["a", "b"]), "b", SPAN),
    (k) => k.b.expr("enumLit", { def: k.t.internEnum(["a", "b"]), variant: 2 }, literals(k.t, "a", "b"), SPAN),
  ),

  exprCase("unary", "a number is negated logically", (k) => k.b.unary("not", bool(k), SPAN), (k) => k.b.unary("not", k.i32(1), SPAN)),
  exprCase("unary", "a test of a number for `null` yields a number", (k) => k.b.unary("isNull", k.i32(1), SPAN), (k) => k.b.expr("unary", { op: "isNull", operand: k.i32(1) }, k.t.i32, SPAN)),
  exprCase("unary", "a test of a number for `undefined` yields a number", (k) => k.b.unary("isUndefined", k.i32(1), SPAN), (k) => k.b.expr("unary", { op: "isUndefined", operand: k.i32(1) }, k.t.i32, SPAN)),
  exprCase("unary", "a presence test yields the option", (k) => k.isSome(none(k)), (k) => k.b.expr("unary", { op: "isSome", operand: none(k) }, k.t.option(k.t.i32), SPAN)),
  exprCase("unary", "the bits of a float are inverted", (k) => k.b.unary("bitNot", k.i32(1), SPAN), (k) => k.b.unary("bitNot", k.f32(1), SPAN)),
  exprCase("unary", "a string is negated", (k) => k.b.unary("neg", k.f32(1), SPAN), (k) => k.b.unary("neg", str(k), SPAN)),

  exprCase("binary-operands", "the operands have two types", (k) => binary(k, "add", k.i32(1), k.i32(1), k.t.i32), (k) => binary(k, "add", k.i32(1), k.f32(1), k.t.i32)),
  exprCase("binary-operands", "integers are divided", (k) => binary(k, "div", k.f32(1), k.f32(2), k.t.f32), (k) => binary(k, "div", k.i32(1), k.i32(2), k.t.i32)),
  exprCase("binary-operands", "a float is shifted", (k) => binary(k, "shl", k.i32(1), k.i32(2), k.t.i32), (k) => binary(k, "shl", k.f32(1), k.f32(2), k.t.f32)),
  exprCase("binary-operands", "objects are compared", (k) => binary(k, "eq", none(k, k.t.str), none(k, k.t.str), k.t.bool), (k) => binary(k, "eq", point(k), point(k), k.t.bool)),
  exprCase("binary-operands", "booleans are ordered", (k) => binary(k, "lt", str(k), str(k), k.t.bool), (k) => binary(k, "lt", bool(k), bool(k), k.t.bool)),
  exprCase("binary-type", "a comparison yields a number", (k) => binary(k, "ge", k.i32(1), k.i32(1), k.t.bool), (k) => binary(k, "ge", k.i32(1), k.i32(1), k.t.i32)),
  exprCase("binary-type", "a sum has another type than its operands", (k) => binary(k, "mul", k.i32(1), k.i32(1), k.t.i32), (k) => binary(k, "mul", k.i32(1), k.i32(1), k.t.i64)),

  exprCase(
    "logical",
    "a number is an operand of and",
    (k) => k.b.expr("logical", { op: "and", left: bool(k), right: bool(k) }, k.t.bool, SPAN),
    (k) => k.b.expr("logical", { op: "and", left: bool(k), right: k.i32(1) }, k.t.bool, SPAN),
  ),
  exprCase(
    "logical",
    "the left of ?? cannot be absent",
    (k) => k.b.expr("logical", { op: "coalesce", left: none(k), right: k.i32(1) }, k.t.i32, SPAN),
    (k) => k.b.expr("logical", { op: "coalesce", left: k.i32(1), right: k.i32(1) }, k.t.i32, SPAN),
  ),
  exprCase(
    "logical",
    "?? of two options yields a value",
    (k) => k.b.expr("logical", { op: "coalesce", left: none(k), right: none(k) }, k.t.option(k.t.i32), SPAN),
    (k) => k.b.expr("logical", { op: "coalesce", left: none(k), right: none(k) }, k.t.i32, SPAN),
  ),
  exprCase(
    "cond",
    "the branches have two types",
    (k) => k.b.expr("cond", { cond: bool(k), then: k.i32(1), else: k.i32(2) }, k.t.i32, SPAN),
    (k) => k.b.expr("cond", { cond: bool(k), then: k.i32(1), else: str(k) }, k.t.i32, SPAN),
  ),

  { rule: "call-callee", when: "a number is called", valid: call((k) => [k.i32(1)]), broken: () => inFn((_, k) => k.b.expr("call", { callee: k.i32(1), args: [] }, k.t.i32, SPAN)) },
  { rule: "call-args", when: "an argument is missing", valid: call((k) => [k.i32(1)]), broken: call(() => []) },
  { rule: "call-args", when: "an argument has another type", valid: call((k) => [k.i32(1)]), broken: call((k) => [str(k)]) },
  { rule: "call-type", when: "the result has another type", valid: call((k) => [k.i32(1)]), broken: call((k) => [k.i32(1)], (k) => k.t.str) },
  {
    rule: "call-type",
    when: "a call of an async function has the type of the awaited value",
    valid: () => inFn((_, k, m) => k.call(k.fnRef(m.fn("load", { async: true }, nothing)))),
    broken: () => inFn((_, k, m) => k.b.expr("call", { callee: k.fnRef(m.fn("load", { async: true }, nothing)), args: [] }, k.t.unit, SPAN)),
  },

  exprCase("intrinsic-arity", "an argument is missing", (k) => k.length(ints(k)), (k) => k.b.expr("intrinsic", { op: "arr.length", typeArgs: [], args: [] }, k.t.i32, SPAN)),
  exprCase(
    "intrinsic-place",
    "a literal is changed in place",
    (k, f) => k.b.expr("intrinsic", { op: "arr.push", typeArgs: [], args: [k.local(f.const("xs", ints(k))), k.i32(1)] }, k.t.i32, SPAN),
    (k) => k.b.expr("intrinsic", { op: "arr.push", typeArgs: [], args: [ints(k), k.i32(1)] }, k.t.i32, SPAN),
  ),
  exprCase(
    "intrinsic-callback",
    "the callback is a number",
    (k, f) => k.b.expr("intrinsic", { op: "arr.some", typeArgs: [], args: [ints(k), f.lambda("test", { params: [["x", k.t.i32]], ret: k.t.bool }, (g) => g.return(bool(k)))] }, k.t.bool, SPAN),
    (k) => k.b.expr("intrinsic", { op: "arr.some", typeArgs: [], args: [ints(k), k.i32(1)] }, k.t.bool, SPAN),
  ),

  exprCase("intrinsic-type", "the length of an array is a string", (k) => k.length(ints(k)), (k) => k.b.expr("intrinsic", { op: "arr.length", typeArgs: [], args: [ints(k)] }, k.t.str, SPAN)),
  {
    rule: "intrinsic-place",
    when: "the array of a read-only ref is changed in place",
    valid: () => inFn((f, k) => pushTo(f, k, "readwrite"), undefined, "vue"),
    broken: () => inFn((f, k) => pushTo(f, k, "read"), undefined, "vue"),
  },

  exprCase("field", "the property does not exist", (k) => prop(k, point(k), "x", k.t.i32), (k) => prop(k, point(k), "y", k.t.i32)),
  exprCase("field", "an optional property is read as present", (k) => prop(k, point(k), "name", k.t.option(k.t.str)), (k) => prop(k, point(k), "name", k.t.str)),
  exprCase("field", "one member of the union lacks the property", (k) => prop(k, figure(k), "size", k.t.i32), (k) => prop(k, figure(k), "text", k.t.str)),
  exprCase("field", "the discriminant has the type of one member", (k) => prop(k, figure(k), "kind", literals(k.t, "circle", "label")), (k) => prop(k, figure(k), "kind", literals(k.t, "circle"))),
  exprCase("field", "a boolean discriminant has the type of one member", (k) => prop(k, result(k), "ok", k.t.bool), (k) => prop(k, result(k), "ok", k.t.enumOf(k.t.internEnum([true])))),
  exprCase("keyed-field", "a key has no property", (k) => keyed(k, ["on", "off"]), (k) => keyed(k, ["on", "auto"])),
  exprCase("keyed-field", "a property has no key", (k) => keyed(k, ["on", "off"]), (k) => keyed(k, ["on"])),
  exprCase("keyed-field", "two properties have different types", (k) => keyed(k, ["on", "off"]), (k) => keyed(k, ["on", "off"], k.f32(0))),
  exprCase("keyed-field", "the key is a string", (k) => keyed(k, ["on", "off"]), (k) => keyed(k, ["on", "off"], k.i32(0), str(k))),
  exprCase(
    "tuple-field",
    "the position is outside the tuple",
    (k) => k.tupleField(k.b.expr("tuple", { elems: [k.i32(1), str(k)] }, k.t.tuple([k.t.i32, k.t.str]), SPAN), 1, k.t.str),
    (k) => k.tupleField(k.b.expr("tuple", { elems: [k.i32(1), str(k)] }, k.t.tuple([k.t.i32, k.t.str]), SPAN), 2, k.t.str),
  ),
  exprCase("index", "a read of an array cannot miss", (k) => index(k, ints(k, 1), k.i32(0), k.t.option(k.t.i32)), (k) => index(k, ints(k, 1), k.i32(0), k.t.i32)),
  exprCase("index", "a constant index is outside a fixed array", (k) => index(k, fixed(k, 1, 2), k.i32(1), k.t.i32), (k) => index(k, fixed(k, 1, 2), k.i32(2), k.t.i32)),
  exprCase("index", "a constant index inside a fixed array can miss", (k) => index(k, fixed(k, 1, 2), k.i32(1), k.t.i32), (k) => index(k, fixed(k, 1, 2), k.i32(1), k.t.option(k.t.i32))),
  exprCase(
    "index",
    "a computed index of a fixed array cannot miss",
    (k, f) => index(k, fixed(k, 1, 2), variable(k, f, k.i32(1)), k.t.option(k.t.i32)),
    (k, f) => index(k, fixed(k, 1, 2), variable(k, f, k.i32(1)), k.t.i32),
  ),
  exprCase("index", "the index is a float", (k) => index(k, ints(k, 1), k.i32(0), k.t.option(k.t.i32)), (k) => index(k, ints(k, 1), k.f32(0), k.t.option(k.t.i32))),
  exprCase(
    "index",
    "the target of an assignment is an option",
    (k, f) => assign(k, index(k, variable(k, f, ints(k)), k.i32(0), k.t.i32), "set", k.i32(1)),
    (k, f) => assign(k, index(k, variable(k, f, ints(k)), k.i32(0), k.t.option(k.t.i32)), "set", none(k)),
  ),
  exprCase("opt-chain", "the result cannot be absent", (k, f) => optChain(k, f, k.t.i32, (it) => k.local(it), k.t.option(k.t.i32)), (k, f) => optChain(k, f, k.t.i32, (it) => k.local(it), k.t.i32)),
  exprCase("opt-chain", "a body without a value yields an option", (k, f) => optChain(k, f, k.t.i32, () => k.b.unitLit(SPAN), k.t.unit), (k, f) => optChain(k, f, k.t.i32, () => k.b.unitLit(SPAN), k.t.option(k.t.i32))),
  exprCase("opt-chain", "the binder is an option", (k, f) => optChain(k, f, k.t.i32, () => k.b.unitLit(SPAN), k.t.unit), (k, f) => optChain(k, f, k.t.option(k.t.i32), () => str(k), k.t.option(k.t.str))),

  exprCase("object-type", "the type is another object", (k) => point(k), (k) => point(k, [set("x", k.i32(1))], object(k.t, [field("x", k.t.i32)]))),
  exprCase("object-part", "a property is not in the shape", (k) => point(k), (k) => point(k, [set("x", k.i32(1)), set("z", k.i32(1))])),
  exprCase("object-part", "an optional property gets a bare value", (k) => point(k, [set("x", k.i32(1)), set("name", none(k, k.t.str))]), (k) => point(k, [set("x", k.i32(1)), set("name", str(k))])),
  exprCase("object-part", "a spread value is an array", (k) => point(k, [spread(point(k))]), (k) => point(k, [set("x", k.i32(1)), spread(ints(k))])),
  exprCase("object-missing", "a required property is not set", (k) => point(k), (k) => point(k, [])),
  exprCase(
    "object-missing",
    "a spread value may lack the property",
    (k) => point(k, [set("x", k.i32(1)), spread(partial(k))]),
    (k) => point(k, [spread(partial(k))]),
  ),

  exprCase("array", "an item has another type", (k) => ints(k, 1), (k) => array(k, [item(str(k))], k.t.array(k.t.i32))),
  exprCase("array", "a fixed array has another length", (k) => fixed(k, 1, 2), (k) => array(k, [item(k.i32(1))], k.t.fixed(k.t.i32, 2))),
  exprCase("array", "a spread value has other elements", (k) => array(k, [{ kind: "spread", value: fixed(k, 1) }], k.t.array(k.t.i32)), (k) => array(k, [{ kind: "spread", value: ints(k) }], k.t.array(k.t.str))),
  exprCase(
    "tuple",
    "an element has another type",
    (k) => k.b.expr("tuple", { elems: [k.i32(1), k.i32(2)] }, k.t.tuple([k.t.i32, k.t.i32]), SPAN),
    (k) => k.b.expr("tuple", { elems: [k.i32(1), k.i32(2)] }, k.t.tuple([k.t.i32, k.t.str]), SPAN),
  ),
  exprCase("template", "a part is an object", (k) => k.text("n=", k.i32(1)), (k) => k.text("p=", point(k))),

  exprCase("assign-place", "the target is a literal", (k, f) => assign(k, variable(k, f, k.i32(1)), "set", k.i32(2)), (k) => assign(k, k.i32(1), "set", k.i32(2))),
  exprCase(
    "assign-place",
    "the target is a property of a new object",
    (k, f) => assign(k, prop(k, k.local(f.const("p", point(k))), "x", k.t.i32), "set", k.i32(2)),
    (k) => assign(k, prop(k, point(k), "x", k.t.i32), "set", k.i32(2)),
  ),
  exprCase(
    "assign-place",
    "the target is a newtype at the type of its base",
    (k, f) => assign(k, k.b.indexTarget(baseOf(k, f), k.i32(0), SPAN), "set", k.i32(2)),
    (k, f) => assign(k, baseOf(k, f), "set", list(k)),
  ),
  exprCase("assign-mutable", "a narrowed const is assigned", (k, f) => assign(k, k.present(variable(k, f, none(k))), "set", k.i32(2)), (k, f) => assign(k, k.present(k.local(f.const("n", none(k)))), "set", k.i32(2))),
  exprCase("assign-mutable", "a const is assigned", (k, f) => assign(k, prop(k, k.local(f.const("p", point(k))), "x", k.t.i32), "set", k.i32(2)), (k, f) => assign(k, k.local(f.const("n", k.i32(1))), "set", k.i32(2))),
  exprCase("assign-value", "the value has another type", (k, f) => assign(k, variable(k, f, k.i32(1)), "set", k.i32(2)), (k, f) => assign(k, variable(k, f, k.i32(1)), "set", str(k))),
  exprCase("assign-value", "a number is appended to a number", (k, f) => assign(k, variable(k, f, str(k)), "concat", k.i32(1)), (k, f) => assign(k, variable(k, f, k.i32(1)), "concat", k.i32(1))),
  exprCase("assign-value", "an object is appended to a string", (k, f) => assign(k, variable(k, f, str(k)), "concat", bool(k)), (k, f) => assign(k, variable(k, f, str(k)), "concat", point(k))),
  exprCase("assign-type", "an appended string yields the value", (k, f) => assign(k, variable(k, f, str(k)), "concat", k.i32(1)), (k, f) => assign(k, variable(k, f, str(k)), "concat", k.i32(1), k.t.i32)),
  exprCase("assign-value", "an integer is divided in place", (k, f) => assign(k, variable(k, f, k.f32(1)), "div", k.f32(2)), (k, f) => assign(k, variable(k, f, k.i32(1)), "div", k.i32(2))),
  exprCase("assign-value", "the target of ??= cannot be absent", (k, f) => assign(k, variable(k, f, none(k)), "coalesce", k.i32(1), k.t.i32), (k, f) => assign(k, variable(k, f, k.i32(1)), "coalesce", k.i32(1))),
  exprCase("assign-type", "??= with a value yields an option", (k, f) => assign(k, variable(k, f, none(k)), "coalesce", k.i32(1), k.t.i32), (k, f) => assign(k, variable(k, f, none(k)), "coalesce", k.i32(1))),

  exprCase("coerce", "a narrower integer is the result", (k) => k.b.coerce("int-widen", k.i32(1), k.t.i64), (k) => k.b.coerce("int-widen", k.i32(1), k.t.u32)),
  exprCase("coerce", "a function is taken for one with a parameter", (k) => k.b.coerce("to-view", k.i32(1), k.t.view), (k, f) => k.b.coerce("some", f.lambda("g", {}, nothing), k.t.option(k.t.fn([k.t.i32], k.t.unit)))),
  exprCase("narrow", "an integer is taken for a name", (k) => k.b.narrow("int-to-enum", "assert", k.i32(1), literals(k.t, 0, 1)), (k) => k.b.narrow("int-to-enum", "assert", k.i32(1), literals(k.t, "a", "b"))),
  exprCase("narrow", "a value that is always present is asserted", (k) => k.b.narrow("some", "assert", none(k), k.t.i32), (k) => k.b.narrow("some", "assert", k.i32(1), k.t.i32)),
  exprCase(
    "await-type",
    "the result is not that of the task",
    (k) => k.await(k.b.expr("task.frames", { count: k.i32(1) }, k.t.task(k.t.unit), SPAN)),
    (k) => k.b.expr("await", { value: k.b.expr("task.frames", { count: k.i32(1) }, k.t.task(k.t.unit), SPAN) }, k.t.i32, SPAN),
  ),
  exprCase("seq-type", "the value has another type", (k) => k.b.expr("seq", { stmts: [], value: k.i32(1) }, k.t.i32, SPAN), (k) => k.b.expr("seq", { stmts: [], value: k.i32(1) }, k.t.str, SPAN)),
  exprCase("error-node", "no diagnostic was reported", (k) => k.i32(1), (k) => k.b.error(SPAN)),
];

/** `{ x?: i32 }` with no property set. */
function partial(k: Kit): HirExpr {
  const shape = k.t.internShape([optional("x", k.t.i32)]);
  return k.b.expr("object", { shape, parts: [] }, k.t.object(shape), SPAN);
}
