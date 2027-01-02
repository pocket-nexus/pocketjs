import {
  attr, assocType, constItem, data, derive, doc, enumItem, externCrate, fieldDef, file, fn, fnParam, impl, implTrait,
  macroItem, mod, self, staticItem, struct, trait, tupleField, typeAlias, use, useGroup, useTree, variant,
} from "../../../microts/compiler/backend/rust/build-item.ts";
import {
  arg, arm, array, assign, binary, block, bound, breakLoop, call, cast, closure, continueLoop, deref, discard, field,
  fieldPat, fnTraitPath, forLoop, generics, ifElse, index, init, itemStmt, letCond, letMut, letStmt, lit, loop,
  macroBraces, macroCall, match, matches, method, neg, not, param, pat, path, pathOf, qualifiedPath, range,
  rangeInclusive, ref, refMut, repeat, ret, select, stmt, structLit, tryOp, tuple, turbofish, ty, unit, unsafeBlock,
  vec, vecRepeat, whereType, whileLoop,
} from "../../../microts/compiler/backend/rust/build.ts";
import type { Expr, Item, RustFile, Stmt } from "../../../microts/compiler/backend/rust/ast.ts";

// A crate that uses every construct of the tree in a position where rustc checks it.

const T = ty.path("T");
const Point = ty.path("Point");
const v = (name: string): Expr => path(name);
const i = lit.i32;
const copyT = param.type("T", [bound.trait("Copy")]);

const types: Item[] = [
  externCrate("alloc"),
  use(useGroup("alloc", "vec::Vec", useTree("string::String", "Text"), useGroup("collections", "*"))),
  use("core::fmt::Write", { vis: "crate" }),
  use("self::inner::*"),
  mod("inner", [constItem("DEPTH", ty.usize, lit.usize(2), { vis: "super" })], { vis: "pub" }),
  struct("Marker", data.unit, { attrs: [doc("A unit struct.\n\nSecond paragraph.")] }),
  struct("Pair", data.tuple(tupleField(T, { vis: "pub" }), ty.u8), { generics: generics([copyT]) }),
  struct("Point", data.named([fieldDef("x", ty.i32, { vis: "pub" }), fieldDef("y", ty.i32), fieldDef("r#type", ty.u8)]), {
    vis: "pub",
    attrs: [derive("Clone", "Copy", "Default", "PartialEq")],
  }),
  struct("View", data.named([fieldDef("items", ty.ref(ty.slice(T), "a")), fieldDef("grid", ty.array(ty.u8, v("N")))]), {
    generics: generics(
      [param.lifetime("a"), param.type("T"), param.constant("N", ty.usize, lit.int(4))],
      [whereType(T, bound.lifetime("a"), bound.trait("Clone"))],
    ),
  }),
  enumItem("Tag", [variant("Low", data.unit, { discriminant: lit.int(1) }), variant("High", data.unit, { discriminant: lit.int(200) })], {
    attrs: [attr("repr", "u8"), derive("Clone", "Copy", "PartialEq", "Eq")],
  }),
  enumItem("Node", [variant("Empty"), variant("Leaf", data.tuple(ty.i32, Point)), variant("Named", data.named([fieldDef("id", ty.u32), fieldDef("at", Point)]))]),
  typeAlias("Table", ty.path("Vec", ty.path("Option", T)), { generics: generics([param.type("T")]), vis: "pub" }),
  typeAlias("Copies", ty.path("Vec", T), { generics: generics([param.type("T")], [whereType(T, bound.trait("Copy"))]) }),
  constItem("_", ty.unit, unit),
  constItem("_", ty.unit, macroCall("assert", binary(lit.f32(1 + 2 ** -24), "==", lit.f32(1)))),
  staticItem("BYTES", ty.ref(ty.array(ty.u8, 4)), lit.bytes(new Uint8Array([0, 34, 92, 255]))),
  staticItem("WORDS", ty.array(ty.i32, 60), array(Array.from({ length: 60 }, (_, n) => i(n * -1001)))),
];

const traits: Item[] = [
  trait("Shape", [
    assocType("Unit", [bound.trait("Copy")]),
    constItem("SIDES", ty.usize, null),
    fn("unit", [], null, { self: self.ref, ret: ty.path("Self::Unit") }),
    fn("grow", [fnParam(pat.wildcard, ty.i32)], block([]), { self: self.refMut }),
  ], { vis: "pub", supers: [bound.trait("Sized")] }),
  implTrait("Shape", Point, [
    typeAlias("Unit", ty.i32),
    constItem("SIDES", ty.usize, lit.int(0)),
    fn("unit", [], block([], field(v("self"), "x")), { self: self.ref, ret: ty.i32, attrs: [attr("inline")] }),
  ]),
  impl(ty.path("View", arg.lifetime("a"), T, arg.constant(v("N"))), [
    fn("first", [], block([], method(field(v("self"), "items"), "first")), {
      self: { kind: "ref", mutable: false, lifetime: "a" },
      ret: ty.option(ty.ref(T, "a")),
    }),
    fn("consume", [], block([stmt(assign(field(v("self"), "grid"), repeat(lit.int(0), v("N"))))], field(v("self"), "grid")), {
      self: self.valueMut,
      ret: ty.array(ty.u8, v("N")),
    }),
  ], { generics: generics([param.lifetime("a"), param.type("T", [bound.trait("Clone")]), param.constant("N", ty.usize)]) }),
  fn("unit_of", [fnParam("s", ty.ref(ty.path("S")))], block([], call(path(qualifiedPath(ty.path("S"), "Shape", "unit")), v("s"))), {
    generics: generics([param.type("S", [bound.trait("Shape")])]),
    ret: ty.path(qualifiedPath(ty.path("S"), "Shape", "Unit")),
  }),
  fn("apply", [fnParam("f", ty.impl(bound.trait(fnTraitPath("Fn", [ty.i32], ty.i32)))), fnParam("g", ty.fnPtr([ty.i32], ty.i32))], block([], binary(call("f", i(1)), "+", call("g", i(-2)))), {
    ret: ty.i32,
  }),
  fn("sum_all", [fnParam("xs", ty.ref(ty.impl(bound.trait("IntoIterator", arg.assoc("Item", ty.i32)), bound.trait("Clone"))))], block([], turbofish(method(method(method(v("xs"), "clone"), "into_iter"), "sum"), ty.i32)), { ret: ty.i32 }),
  fn("size", [], block([], v("N")), { isConst: true, generics: generics([param.constant("N", ty.usize)]), ret: ty.usize }),
  fn("never", [], block([], loop(block([]))), { ret: ty.never }),
];

const control: Stmt[] = [
  letStmt("late", null, ty.i32),
  stmt(assign(v("late"), i(3))),
  letMut("total", lit.i64(0)),
  stmt(assign(v("total"), cast(v("late"), ty.i64), "+=")),
  letMut("items", vec(i(1), i(2), i(-3))),
  stmt(forLoop(pat.ref(pat.bindMut("item")), method(v("items"), "iter"), block([
    stmt(ifElse(binary(v("item"), "==", i(2)), block([stmt(continueLoop("outer"))]))),
    stmt(assign(v("total"), cast(v("item"), ty.i64), "-=")),
  ]), "outer")),
  stmt(whileLoop(letCond(pat.tupleStruct("Some", pat.bind("top")), method(v("items"), "pop")), block([
    stmt(ifElse(binary(v("top"), "<", i(0)), block([stmt(breakLoop())]), ifElse(letCond(pat.constant(i(7)), v("top")), block([stmt(ret())])))),
  ]))),
  stmt(whileLoop(binary(structLit("Point", [init("x", i(0))], call("Point::default")), "!=", call("Point::default")), block([]))),
  letStmt("found", loop(block([stmt(breakLoop("search", v("late")))]), "search")),
  letStmt("odd", loop(block([stmt(breakLoop(null, block([stmt(breakLoop("inner", i(1)))], null, "inner")))]))),
  letStmt("choice", match(v("found"), [
    arm(pat.bind("n", pat.or([pat.rangeInclusive(i(-5), i(5)), pat.range(i(100), null)])), v("n")),
    arm(pat.constant(i(-9)), block([stmt(assign(v("total"), lit.i64(1)))], i(0))),
    arm(pat.bind("n"), method(block([], v("n")), "abs"), binary(v("n"), ">", v("odd"))),
    arm(pat.wildcard, unsafeBlock(block([], i(4)))),
  ])),
  // Block-like heads in statement position: a method call continues, an operator is parenthesised.
  discard(method(match(v("choice"), [arm(pat.wildcard, i(1))]), "abs")),
  discard(method(select(binary(v("choice"), ">", i(0)), i(1), i(2)), "pow", lit.u32(2))),
  discard(binary(unsafeBlock(block([], i(1))), "+", i(1))),
  discard(binary(select(v("true_flag"), i(1), i(2)), "-", i(1))),
  discard(index(block([], array([i(1)])), lit.int(0))),
  stmt(unsafeBlock(block([stmt(call("drop", i(1)))]))),
  { kind: "empty" },
];

const exprs: Stmt[] = [
  letStmt("point", structLit("Point", [init("x", i(1)), init("y", neg(i(-1)))], call("Point::default"))),
  letStmt("r#type", lit.u8(4)),
  letStmt("other", structLit("Point", [init("r#type")], v("point"))),
  letStmt("node", call("Node::Leaf", i(1), v("other"))),
  letStmt("sum", match(ref(v("node")), [
    arm(pat.path("Node::Empty"), i(0)),
    arm(pat.tupleStruct("Node::Leaf", pat.bind("n"), pat.struct("Point", [fieldPat("x"), fieldPat("y", pat.wildcard)], true)), binary(deref(v("n")), "+", deref(v("x")))),
    arm(pat.struct("Node::Named", [fieldPat("id")], true), block([], cast(deref(v("id")), ty.i32))),
  ])),
  letStmt("turbo", turbofish(method(method(range(i(0), i(3)), "map", closure([pat.bind("n")], binary(v("n"), "*", i(2)))), "collect"), ty.path("Vec", ty.infer))),
  letStmt("grid", vecRepeat(lit.u8(0), binary(path("DEPTH"), "*", lit.int(2)))),
  letStmt("part", ref(index(v("grid"), rangeInclusive(null, lit.int(1))))),
  letStmt("less", binary(binary(lit.usize(1), "+", cast(method(v("part"), "len"), ty.usize)), "<", lit.usize(9))),
  letStmt("less_body", ifElse(binary(v("point"), "==", structLit("Point", [init("x", i(0))], v("point"))), block([], i(1)), block([], i(2)))),
  letStmt(pat.tuple(pat.bind("first"), pat.rest), tuple(v("sum"), lit.bool(false), lit.char("'"))),
  letStmt("single", tuple(v("first")), ty.tuple(ty.i32)),
  letStmt("nested", field(tuple(tuple(i(1), i(2)), i(3)), 0, 1)),
  letStmt("callable", structLit("Holder", [init("f", closure([{ pat: pat.bind("n"), ty: ty.i32 }], block([], v("n")), { ret: ty.i32 }))])),
  letStmt("called", call(field(v("callable"), "f"), v("nested"))),
  letMut("text", call(path("Text::new"))),
  letStmt("written", method(macroCall("core::write", v("text"), lit.str("{}{{}}\n\u202e"), v("called")), "is_ok")),
  stmt(macroCall("debug_assert", matches(v("node"), pat.or([pat.path("Node::Empty"), pat.tupleStruct("Node::Leaf", pat.rest)]), not(v("less"))))),
  letMut("slot", i(5)),
  stmt(assign(deref(refMut(v("slot"))), binary(v("slot"), "<<", lit.int(1)))),
  letStmt("sized", call(path("size", [arg.constant(binary(path("DEPTH"), "+", lit.int(1)))]))),
  letStmt("generic", structLit(pathOf("View", [ty.u8, arg.constant(lit.int(2))]), [init("items", ref(array([lit.u8(1)]))), init("grid", repeat(lit.u8(0), lit.int(2)))])),
  letStmt("max", lit.i64(-(2n ** 63n))),
  letStmt("floats", array([lit.f32(0.1), lit.f32(1e-20), lit.f32(-0), lit.f32(Infinity)])),
  letStmt("doubles", array([lit.f64(1e21), lit.f64(5e-324), lit.f64(NaN), lit.f64(Number.MAX_VALUE)])),
  itemStmt(constItem("LOCAL", ty.ref(ty.str), lit.str("local"))),
  letStmt("braces", macroBraces("alloc::vec", lit.int(1), lit.int(2)), ty.path("Vec", ty.u8)),
];

const functions: Item[] = [
  struct("Holder", data.named([fieldDef("f", ty.fnPtr([ty.i32], ty.i32))])),
  fn("control", [fnParam("true_flag", ty.bool)], block(control), { vis: "pub" }),
  fn("exprs", [], block(exprs), { vis: "pub" }),
  fn("lookup", [fnParam("xs", ty.ref(ty.slice(ty.option(ty.i32)))), fnParam(pat.tuple(pat.bind("at"), pat.bindMut("extra")), ty.tuple(ty.usize, ty.i32))], block([
    stmt(assign(v("extra"), tryOp(deref(tryOp(method(v("xs"), "get", v("at"))))), "^=")),
    stmt(ifElse(letCond(pat.slice(pat.bind("_a"), pat.bind("_b", pat.rest)), v("xs")), block([]))),
    stmt(match(array([v("extra"), i(0)]), [
      arm(pat.slice(pat.bind("_n", pat.range(i(1), null)), pat.range(i(1), null)), block([])),
      arm(pat.wildcard, block([])),
    ])),
    stmt(match(tuple(v("at"), v("extra")), [
      arm(pat.tuple(pat.constant(lit.int(0)), pat.wildcard), block([])),
      arm(pat.tuple(pat.wildcard, pat.bindRef("_r")), block([])),
    ])),
  ], call("Some", v("extra"))), { ret: ty.option(ty.i32) }),
  macroItem(macroBraces("crate::noop", lit.int(1))),
  macroItem(macroCall("crate::noop", lit.int(1))),
];

/** Needs a macro `noop` at the crate root, for the macro items. */
export function showcase(): RustFile {
  return file(
    [...types, ...traits, ...functions],
    [doc("Every construct of the syntax tree."), attr("allow", "warnings")],
  );
}
