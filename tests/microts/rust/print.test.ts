import { describe, expect, test } from "bun:test";
import {
  attr, assocType, constItem, data, derive, doc, enumItem, externCrate, fieldDef, file, fn, fnParam, impl, implTrait,
  macroItem, meta, mod, self, staticItem, struct, trait, tupleField, typeAlias, use, useGroup, useTree, variant,
} from "../../../microts/compiler/backend/rust/build-item.ts";
import {
  arg, arm, array, assign, binary, block, bound, breakLoop, call, closure, continueLoop, discard, field, fieldPat,
  fnTraitPath, forLoop, generics, ifElse, init, itemStmt, letCond, letMut, letStmt, lit, loop, macroBraces, macroCall,
  match, matches, method, param, pat, path, pathOf, qualifiedPath, range, ref, repeat, ret, select, stmt, structLit, tuple,
  turbofish, ty, unit, unsafeBlock, vec, vecRepeat, whereType, whileLoop,
} from "../../../microts/compiler/backend/rust/build.ts";
import type { Expr, Item, Pattern, Type } from "../../../microts/compiler/backend/rust/ast.ts";
import {
  printExpr, printFile, printItem, printPattern, printStmt, printType,
} from "../../../microts/compiler/backend/rust/print.ts";

const [a, b, c] = [path("a"), path("b"), path("c")] as const;
const empty = block([]);
const T = ty.path("T");

function table<N>(name: string, print: (node: N) => string, rows: readonly (readonly [N, string])[]): void {
  describe(name, () => {
    for (const [node, expected] of rows) test(expected, () => expect(print(node)).toBe(expected));
  });
}

table<Type>("types", printType, [
  [ty.path("alloc::vec::Vec", ty.u8), "alloc::vec::Vec<u8>"],
  [ty.path("::core::cell::Cell", T), "::core::cell::Cell<T>"],
  [ty.path("Slab", arg.lifetime("a"), T, arg.constant(lit.int(4))), "Slab<'a, T, 4>"],
  [ty.path("B", arg.constant(path("N"))), "B<N>"],
  [ty.path("B", arg.constant(lit.int(-1))), "B<-1>"],
  [ty.path("B", arg.constant(binary(path("N"), "+", lit.int(1)))), "B<{ N + 1 }>"],
  [ty.path(qualifiedPath(T, "Iterator", "Item")), "<T as Iterator>::Item"],
  [ty.path(qualifiedPath(ty.slice(T), null, "Out")), "<[T]>::Out"],
  [ty.ref(ty.str), "&str"],
  [ty.ref(ty.str, "static"), "&'static str"],
  [ty.refMut(T, "a"), "&'a mut T"],
  [ty.ref(ty.refMut(T)), "&&mut T"],
  [ty.tuple(ty.u8), "(u8,)"],
  [ty.tuple(ty.u8, ty.bool), "(u8, bool)"],
  [ty.array(ty.u8, 4), "[u8; 4]"],
  [ty.array(ty.u8, binary(path("N"), "*", lit.int(2))), "[u8; N * 2]"],
  [ty.slice(ty.u8), "[u8]"],
  [ty.unit, "()"],
  [ty.never, "!"],
  [ty.infer, "_"],
  [ty.impl(bound.trait("Iterator", arg.assoc("Item", ty.u8)), bound.lifetime("a")), "impl Iterator<Item = u8> + 'a"],
  [ty.ref(ty.impl(bound.trait("A"), bound.trait("B"))), "&(impl A + B)"],
  [ty.ref(ty.impl(bound.trait("A"))), "&impl A"],
  [ty.impl(bound.trait(fnTraitPath("Fn", [ty.u8], ty.bool))), "impl Fn(u8) -> bool"],
  [ty.fnPtr([ty.u8, ty.ref(T)], ty.bool), "fn(u8, &T) -> bool"],
  [ty.fnPtr([]), "fn()"],
]);

table<Expr>("literals", printExpr, [
  [lit.i32(1), "1i32"],
  [lit.i64(-(2n ** 63n)), "-9223372036854775808i64"],
  [lit.int(7), "7"],
  [lit.f64(1), "1.0f64"],
  [lit.f32(0.1), "0.1f32"],
  // Halfway between two f32 values: Math.fround takes 1, the shortest decimal rounds up.
  [lit.f32(1 + 2 ** -24), "1.0f32"],
  [lit.f64(1e21), "1e+21f64"],
  [lit.f64(5e-324), "5e-324f64"],
  [lit.f64(-0), "-0.0f64"],
  [lit.f64(NaN), "core::f64::NAN"],
  [lit.f32(-Infinity), "core::f32::NEG_INFINITY"],
  [lit.f32(1e39), "core::f32::INFINITY"],
  [lit.bool(true), "true"],
  [lit.char("'"), "'\\''"],
  [lit.char('"'), "'\"'"],
  [lit.char("😀"), "'😀'"],
  [lit.str('a"b\\c\n\r\t\0'), '"a\\"b\\\\c\\n\\r\\t\\0"'],
  [lit.str("it's 中文 é 😀"), '"it\'s 中文 é 😀"'],
  [lit.str("\x07\x7f\x9f\u202e\u200d\ufeff\u2028"), '"\\u{7}\\u{7f}\\u{9f}\\u{202e}\\u{200d}\\u{feff}\\u{2028}"'],
  [lit.bytes(new Uint8Array([0x61, 0x22, 0x5c, 0, 0xff])), 'b"a\\"\\\\\\x00\\xff"'],
]);

test("literals Rust cannot express are compiler bugs", () => {
  expect(() => printExpr(lit.str("\ud83d"))).toThrow("lone surrogate");
  expect(() => printExpr(lit.char("ab"))).toThrow("one code point");
  expect(() => lit.i32(1.5)).toThrow("exact integer");
  for (const literal of [() => lit.u8(256), () => lit.u8(-1), () => lit.i8(128), () => lit.i64(2n ** 63n)]) {
    expect(literal).toThrow("out of range");
  }
  expect([lit.u8(255), lit.i8(-128), lit.u64(2n ** 64n - 1n)].map(printExpr)).toEqual(["255u8", "-128i8", "18446744073709551615u64"]);
  expect(() => printExpr({ kind: "lit", lit: { kind: "float", value: 1e39, suffix: "f32" } })).toThrow("range of f32");
  expect(() => printExpr({ kind: "lit", lit: { kind: "float", value: -1, suffix: null } })).toThrow("unary minus");
});

table<Expr>("expressions", printExpr, [
  [path("Vec", [ty.u8]), "Vec::<u8>"],
  [path(qualifiedPath(T, "Default", "default")), "<T as Default>::default"],
  [call("f", a, b), "f(a, b)"],
  [turbofish(method(a, "collect"), ty.path("Vec", ty.infer)), "a.collect::<Vec<_>>()"],
  [vec(a, b), "alloc::vec![a, b]"],
  [vec(), "alloc::vec![]"],
  [vecRepeat(lit.int(0), a), "alloc::vec![0; a]"],
  [macroCall("format_args", lit.str("{}"), a), 'format_args!("{}", a)'],
  [macroBraces("m", a), "m! { a }"],
  [macroCall("size", { kind: "type", ty: T }), "size!(T)"],
  [matches(a, pat.or([pat.path("X"), pat.path("Y")]), b), "matches!(a, X | Y if b)"],
  [structLit("S", []), "S {}"],
  [structLit(pathOf("S", [T]), [init("a"), init("b", c)], path("d")), "S::<T> { a, b: c, ..d }"],
  [unit, "()"],
  [tuple(a), "(a,)"],
  [tuple(a, b), "(a, b)"],
  [array([a, b]), "[a, b]"],
  [repeat(a, b), "[a; b]"],
  [select(a, b, c), "if a { b } else { c }"],
  [loop(block([stmt(breakLoop())])), "loop {\n    break;\n}"],
  [whileLoop(letCond(pat.tupleStruct("Some", pat.bind("x")), a), empty, "w"), "'w: while let Some(x) = a {}"],
  [forLoop(pat.bind("i"), range(a, b), block([stmt(continueLoop("o"))]), "o"), "'o: for i in a..b {\n    continue 'o;\n}"],
  [block([], a, "b"), "'b: {\n    a\n}"],
  [unsafeBlock(block([], a)), "unsafe {\n    a\n}"],
  [closure([], a), "|| a"],
  [
    closure([{ pat: pat.bind("x"), ty: T }, pat.or([pat.bind("y"), pat.bind("y")])], block([], a), { move: true, ret: T }),
    "move |x: T, (y | y)| -> T {\n    a\n}",
  ],
  [ret(), "return"],
]);

test("if, else if, match arms and nested blocks", () => {
  const chain = ifElse(a, block([stmt(call("f"))]), ifElse(letCond(pat.path("None"), b), empty, block([], c)));
  expect(printExpr(chain)).toBe("if a {\n    f();\n} else if let None = b {} else {\n    c\n}");
  const arms = match(a, [
    arm(pat.or([pat.constant(lit.int(-1)), pat.rangeInclusive(lit.int(1), lit.int(5))]), b),
    arm(pat.bind("n"), block([stmt(ret(c))]), binary(a, ">", b)),
    arm(pat.wildcard, loop(empty)),
  ]);
  expect(printExpr(arms)).toBe(
    "match a {\n    -1 | 1..=5 => b,\n    n if a > b => {\n        return c;\n    }\n    _ => loop {},\n}",
  );
});

table<Pattern>("patterns", printPattern, [
  [pat.wildcard, "_"],
  [pat.bindMut("x"), "mut x"],
  [pat.bindRef("x"), "ref x"],
  [pat.bindRefMut("x"), "ref mut x"],
  [pat.bind("x", pat.or([pat.constant(lit.int(1)), pat.constant(lit.int(2))])), "x @ (1 | 2)"],
  [pat.constant(lit.str("a")), '"a"'],
  [pat.range(lit.int(1), null), "1.."],
  [pat.path("E::A"), "E::A"],
  [pat.tupleStruct("E::B", pat.bind("x"), pat.rest), "E::B(x, ..)"],
  [pat.struct("S", [fieldPat("a"), fieldPat("b", pat.wildcard), fieldPat("c", pat.bindMut("c"))], true), "S { a, b: _, mut c, .. }"],
  [pat.struct("S", [], true), "S { .. }"],
  [pat.tuple(pat.bind("x")), "(x,)"],
  [pat.tuple(pat.rest), "(..)"],
  [pat.tuple(pat.or([pat.path("X"), pat.path("Y")]), pat.wildcard), "(X | Y, _)"],
  [pat.slice(pat.bind("x"), pat.range(lit.int(1), null)), "[x, (1..)]"],
  [pat.slice(pat.bind("x", pat.range(lit.int(1), null)), pat.wildcard), "[x @ (1..), _]"],
  [pat.slice(pat.bind("x", pat.rest)), "[x @ ..]"],
  [pat.ref(pat.bind("x")), "&x"],
  [pat.refMut(pat.bind("x")), "&mut x"],
  [pat.ref(pat.bindMut("x")), "&(mut x)"],
  [pat.ref(pat.rangeInclusive(lit.int(1), lit.int(5))), "&(1..=5)"],
  [pat.ref(pat.or([pat.path("X"), pat.path("Y")])), "&(X | Y)"],
]);

test("statements", () => {
  expect(printStmt(letStmt("x"))).toBe("let x;");
  expect(printStmt(letMut("x", a, ty.u8))).toBe("let mut x: u8 = a;");
  expect(printStmt(letStmt(pat.or([pat.bind("x"), pat.bind("x")]), a))).toBe("let (x | x) = a;");
  expect(printStmt(stmt(assign(a, b, "+=")))).toBe("a += b;");
  expect(printStmt(discard(select(a, b, c)))).toBe("if a { b } else { c };");
  expect(printStmt(itemStmt(constItem("K", ty.u8, lit.int(1))))).toBe("const K: u8 = 1;");
  expect(printStmt({ kind: "empty" })).toBe(";");
});

table<Item>("items", printItem, [
  [use("a::b"), "use a::b;"],
  [use("a::*", { vis: "crate" }), "pub(crate) use a::*;"],
  [use(useGroup("a", "self", useTree("b", "_"), useGroup("c", "d", "*"))), "use a::{self, b as _, c::{d, *}};"],
  [externCrate("alloc"), "extern crate alloc;"],
  [mod("m", null, { vis: "pub" }), "pub mod m;"],
  [mod("m", []), "mod m {}"],
  [mod("m", [use("a"), use("b"), fn("f", [], empty)]), "mod m {\n    use a;\n    use b;\n\n    fn f() {}\n}"],
  [struct("U", data.unit), "struct U;"],
  [struct("P", data.tuple(ty.u8, tupleField(ty.u8, { vis: "pub" })), { attrs: [derive("Clone", "Copy")] }), "#[derive(Clone, Copy)]\nstruct P(u8, pub u8);"],
  [
    struct("S", data.named([fieldDef("a", ty.u8, { vis: "pub" }), fieldDef("b", T, { attrs: [attr("cfg", meta.value("feature", { kind: "str", value: "trace" }))] })]), {
      vis: "pub",
      generics: generics([param.type("T")]),
    }),
    'pub struct S<T> {\n    pub a: u8,\n    #[cfg(feature = "trace")]\n    b: T,\n}',
  ],
  [
    enumItem("E", [variant("A", data.unit, { discriminant: lit.int(1) }), variant("B", data.tuple(ty.u8)), variant("C", data.named([fieldDef("x", ty.u8)]))], {
      attrs: [attr("repr", "u8")],
    }),
    "#[repr(u8)]\nenum E {\n    A = 1,\n    B(u8),\n    C { x: u8 },\n}",
  ],
  [impl(ty.path("S"), []), "impl S {}"],
  [
    implTrait(
      pathOf("From", [T]),
      ty.path("S", T),
      [fn("from", [fnParam("v", T)], block([], a), { ret: ty.self, attrs: [attr("inline")] })],
      { generics: generics([param.type("T", [bound.trait("Copy")])], [whereType(ty.path("S", T), bound.maybe("Sized"))]) },
    ),
    "impl<T: Copy> From<T> for S<T>\nwhere\n    S<T>: ?Sized,\n{\n    #[inline]\n    fn from(v: T) -> Self {\n        a\n    }\n}",
  ],
  [
    trait("Tr", [
      assocType("Out", [bound.trait("Copy")]),
      constItem("N", ty.usize, null),
      fn("get", [], null, { self: self.ref, ret: ty.path("Self::Out") }),
      fn("set", [fnParam(pat.wildcard, ty.u8)], empty, { self: self.refMut }),
    ], { supers: [bound.trait("Sized")] }),
    "trait Tr: Sized {\n    type Out: Copy;\n\n    const N: usize;\n\n    fn get(&self) -> Self::Out;\n\n    fn set(&mut self, _: u8) {}\n}",
  ],
  [
    fn("f", [fnParam(pat.tuple(pat.bind("x"), pat.bindMut("y")), ty.tuple(T, T))], empty, {
      vis: "super",
      isConst: true,
      generics: generics([param.lifetime("a"), param.lifetime("b", ["a"]), param.type("T", [bound.lifetime("a")]), param.constant("N", ty.usize)]),
    }),
    "pub(super) const fn f<'a, 'b: 'a, T: 'a, const N: usize>((x, mut y): (T, T)) {}",
  ],
  [constItem("_", ty.unit, unit), "const _: () = ();"],
  [staticItem("TABLE", ty.ref(ty.slice(ty.u8)), ref(array([lit.int(1)])), { vis: "pub" }), "pub static TABLE: &[u8] = &[1];"],
  [typeAlias("A", ty.path("Vec", T), { generics: generics([param.type("T", [], ty.u8)]) }), "type A<T = u8> = Vec<T>;"],
  [macroItem(macroCall("m", a)), "m!(a);"],
  [macroItem(macroBraces("m", a)), "m! { a }"],
  [struct("D", data.unit, { attrs: [doc("one\n\ntwo\r\u202e")] }), "/// one\n///\n/// two\\u{d}\\u{202e}\nstruct D;"],
]);

test("items reject parts that are legal elsewhere only", () => {
  expect(() => printItem(fn("f", [], null))).toThrow("no body");
  expect(() => printItem(fn("f", [], empty, { self: self.ref }))).toThrow("takes self");
  expect(() => printItem(constItem("K", ty.u8, null))).toThrow("no value");
  expect(() => printItem(fn("type", [], empty))).toThrow("not a Rust identifier");
});

test("visibility is rejected where Rust has none", () => {
  const method = fn("f", [], empty, { vis: "pub" });
  expect(printItem(impl(T, [method]))).toContain("pub fn f()");
  for (const item of [
    implTrait("Tr", T, [method]),
    trait("Tr", [method]),
    impl(T, [], { vis: "pub" }),
    macroItem(macroCall("m"), { vis: "pub" }),
    enumItem("E", [variant("A", data.named([fieldDef("x", ty.u8, { vis: "pub" })]))]),
    enumItem("E", [variant("A", data.tuple(tupleField(ty.u8, { vis: "pub" })))]),
  ]) {
    expect(() => printItem(item)).toThrow("no visibility");
  }
});

test("labels and lifetime parameters have names of their own", () => {
  expect(printExpr(loop(empty, "r#type"))).toBe("'r#type: loop {}");
  for (const name of ["static", "_", "type"]) {
    expect(() => printExpr(loop(empty, name))).toThrow("not a lifetime or label name");
    expect(() => printItem(fn("f", [], empty, { generics: generics([param.lifetime(name)]) }))).toThrow("not a lifetime");
  }
  expect(() => printExpr(closure([], block([], a, "x"), { ret: T }))).toThrow("unlabelled block");
});

test("the where clause of an alias stands before `=`, that of an associated type after it", () => {
  const where = generics([param.type("T")], [whereType(T, bound.trait("Copy"))]);
  const alias = typeAlias("A", T, { generics: where });
  expect(printItem(alias)).toBe("type A<T>\nwhere\n    T: Copy = T;");
  expect(printItem(implTrait("Tr", ty.u8, [alias]))).toBe("impl Tr for u8 {\n    type A<T> = T\n    where\n        T: Copy;\n}");
});

test("a complete path takes no further generic arguments", () => {
  expect(() => ty.path(pathOf("S"), T)).toThrow("complete path");
  expect(() => path(pathOf("S"), [T])).toThrow("complete path");
  expect(() => bound.trait(pathOf("S"), T)).toThrow("complete path");
});

test("a file has its inner attributes first and ends in one line break", () => {
  const source = file([use("a"), struct("A", data.unit), struct("B", data.unit)], [doc("Generated."), attr("allow", "unused")]);
  expect(printFile(source)).toBe("//! Generated.\n#![allow(unused)]\n\nuse a;\n\nstruct A;\n\nstruct B;\n");
  expect(printFile(file([]))).toBe("");
});

describe("breaking at 100 columns", () => {
  const long = (n: number): Expr => path(`argument_with_a_long_name_${n}`);
  const args = [1, 2, 3, 4].map(long);

  test("argument lists, one per line with a trailing comma", () => {
    expect(printStmt(stmt(call("f", ...args)))).toBe(
      "f(\n    argument_with_a_long_name_1,\n    argument_with_a_long_name_2,\n    argument_with_a_long_name_3,\n    argument_with_a_long_name_4,\n);",
    );
  });
  test("exactly 100 columns stay on one line", () => {
    const pad = (n: number): string => printStmt(stmt(call("f", path("x".repeat(n)), a)));
    expect(pad(93)).toBe(`f(${"x".repeat(93)}, a);`);
    expect(pad(93)).toHaveLength(100);
    expect(pad(94)).toBe(`f(\n    ${"x".repeat(94)},\n    a,\n);`);
  });
  test("method chains, before every call", () => {
    const receiver = field(path("self"), "rows");
    const chain = method(method(method(receiver, "iter"), "map", long(1), long(2)), "filter", long(3));
    expect(printExpr(chain)).toBe(
      "self.rows\n    .iter()\n    .map(argument_with_a_long_name_1, argument_with_a_long_name_2)\n    .filter(argument_with_a_long_name_3)",
    );
  });
  test("operator runs, before every operator", () => {
    const sum = args.reduce((left, right) => binary(left, "+", right));
    expect(printStmt(letStmt("x", sum))).toBe(
      "let x = argument_with_a_long_name_1\n    + argument_with_a_long_name_2\n    + argument_with_a_long_name_3\n    + argument_with_a_long_name_4;",
    );
  });
  test("the first operand stays whole when a break after it is enough", () => {
    const sum = args.reduce((left, right) => binary(left, "+", right), call("f", a));
    expect(printStmt(letStmt("x", sum)).split("\n").slice(0, 2)).toEqual(["let x = f(a)", "    + argument_with_a_long_name_1"]);
  });
  test("struct literals with a base take no comma after it", () => {
    const text = printExpr(structLit("Settings", [init("first", long(1)), init("second", long(2))], call("g", long(3), a)));
    expect(text).toBe(
      "Settings {\n    first: argument_with_a_long_name_1,\n    second: argument_with_a_long_name_2,\n    ..g(argument_with_a_long_name_3, a)\n}",
    );
  });
  test("the length of a list is not limited by the arguments a call can have", () => {
    const length = 200_000;
    const items = Array.from({ length }, (_, i) => constItem(`N${i}`, ty.u8, lit.int(1)));
    expect(printFile({ attrs: [], items }).split("\n").length).toBe(length + 1);
    expect(printExpr(array(Array.from({ length }, () => path("x")))).split("\n").length).toBe(length + 2);
  });

  test("tables of literals fill their lines", () => {
    const text = printExpr(array(Array.from({ length: 300 }, (_, i) => lit.int(i % 2 === 0 ? i : -i))));
    const lines = text.split("\n");
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(100);
    expect(lines.length).toBeLessThan(25);
    expect(lines.at(-2)?.endsWith("-299,")).toBe(true);
  });
  test("a deep operator run does not exhaust the stack", () => {
    let sum: Expr = a;
    for (let i = 0; i < 20_000; i++) sum = binary(sum, "+", b);
    expect(printExpr(sum).split("\n")).toHaveLength(20_001);
  });
});
