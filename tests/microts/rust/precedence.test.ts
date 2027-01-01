import { describe, expect, test } from "bun:test";
import type { Expr } from "../../../microts/compiler/backend/rust/ast.ts";
import {
  assign, binary, block, breakLoop, call, cast, closure, deref, field, forLoop, ifElse, index, letCond, lit, loop,
  macroBraces, match, method, neg, not, pat, path, range, rangeInclusive, ref, refMut, ret, select, stmt, structLit,
  tryOp, ty, unsafeBlock, whileLoop,
} from "../../../microts/compiler/backend/rust/build.ts";
import { printExpr, printStmt } from "../../../microts/compiler/backend/rust/print.ts";

const [a, b, c, d] = [path("a"), path("b"), path("c"), path("d")] as const;
const x = path("x");
const value = block([], a);
const empty = block([]);
const S = structLit("S", []);
const id = closure([pat.bind("x")], x);

function table(name: string, rows: readonly (readonly [Expr, string])[]): void {
  describe(name, () => {
    for (const [expr, expected] of rows) test(expected, () => expect(printExpr(expr)).toBe(expected));
  });
}

table("binary operators", [
  [binary(binary(a, "+", b), "+", c), "a + b + c"],
  [binary(a, "+", binary(b, "+", c)), "a + (b + c)"],
  [binary(a, "-", binary(b, "-", c)), "a - (b - c)"],
  [binary(binary(a, "-", b), "+", c), "a - b + c"],
  [binary(binary(a, "+", b), "*", c), "(a + b) * c"],
  [binary(a, "+", binary(b, "*", c)), "a + b * c"],
  [binary(binary(a, "*", b), "/", binary(c, "%", d)), "a * b / (c % d)"],
  [binary(binary(a, "<<", b), "+", c), "(a << b) + c"],
  [binary(a, "<<", binary(b, "+", c)), "a << b + c"],
  [binary(binary(a, "&", b), "==", c), "a & b == c"],
  [binary(a, "&", binary(b, "==", c)), "a & (b == c)"],
  [binary(a, "|", binary(b, "^", binary(c, "&", d))), "a | b ^ c & d"],
  [binary(binary(binary(a, "|", b), "^", c), "&", d), "((a | b) ^ c) & d"],
  [binary(binary(a, "==", b), "==", c), "(a == b) == c"],
  [binary(a, "<", binary(b, "<", c)), "a < (b < c)"],
  [binary(binary(a, "||", b), "&&", c), "(a || b) && c"],
  [binary(a, "||", binary(b, "&&", c)), "a || b && c"],
]);

table("unary operators and casts", [
  [neg(neg(a)), "-(-a)"],
  [not(not(a)), "!!a"],
  [neg(lit.i32(-1)), "-(-1i32)"],
  [neg(binary(a, "+", b)), "-(a + b)"],
  [binary(neg(a), "+", b), "-a + b"],
  [deref(field(a, "b")), "*a.b"],
  [field(deref(a), "b"), "(*a).b"],
  [ref(index(a, b)), "&a[b]"],
  [index(ref(a), b), "(&a)[b]"],
  [ref(refMut(a)), "&&mut a"],
  [binary(a, "&", ref(b)), "a & &b"],
  [ref(binary(a, "+", b)), "&(a + b)"],
  [cast(neg(a), ty.u32), "-a as u32"],
  [neg(cast(a, ty.i32)), "-(a as i32)"],
  [cast(binary(a, "+", b), ty.u32), "(a + b) as u32"],
  [cast(cast(a, ty.u8), ty.u32), "a as u8 as u32"],
  [binary(a, "*", cast(b, ty.u32)), "a * b as u32"],
  [method(cast(a, ty.u32), "abs"), "(a as u32).abs()"],
  [method(lit.i32(-1), "abs"), "(-1i32).abs()"],
  [method(lit.f64(1), "sqrt"), "1.0f64.sqrt()"],
]);

table("a cast before `<`", [
  [binary(cast(a, ty.usize), "<", b), "(a as usize) < b"],
  [binary(cast(a, ty.usize), "<<", b), "(a as usize) << b"],
  [binary(cast(a, ty.usize), ">", b), "a as usize > b"],
  [binary(cast(a, ty.usize), "<=", b), "a as usize <= b"],
  [binary(b, "<", cast(a, ty.usize)), "b < a as usize"],
  [binary(binary(a, "+", cast(b, ty.usize)), "<", c), "a + (b as usize) < c"],
  [binary(binary(a, "+", binary(b, "*", cast(c, ty.usize))), "<", d), "a + b * (c as usize) < d"],
  [binary(binary(cast(a, ty.usize), "+", b), "<", c), "a as usize + b < c"],
  [binary(binary(a, "<<", cast(b, ty.u32)), "<<", c), "a << (b as u32) << c"],
  [binary(call("f", cast(a, ty.usize)), "<", b), "f(a as usize) < b"],
]);

table("assignment and ranges", [
  [assign(deref(a), binary(b, "+", c)), "*a = b + c"],
  [assign(a, b, "<<="), "a <<= b"],
  [assign(a, id), "a = |x| x"],
  [assign(a, range(b, c)), "a = b..c"],
  [range(binary(a, "||", b), binary(c, "+", d)), "a || b..c + d"],
  [range(null, null), ".."],
  [rangeInclusive(null, a), "..=a"],
  [range(a, null), "a.."],
  [range(range(a, b), c), "(a..b)..c"],
  [method(range(a, b), "rev"), "(a..b).rev()"],
  [binary(range(a, b), "==", range(c, d)), "(a..b) == (c..d)"],
  [range(field(x, 0), field(x, 1)), "x.0..x.1"],
  [ref(range(a, b)), "&(a..b)"],
  [assign(range(null, a), b), "(..a) = b"],
  [structLit("S", [], range(null, a)), "S { ..(..a) }"],
  [structLit("S", [], assign(range(null, a), b)), "S { ..(..a) = b }"],
  [structLit("S", [], range(a, b)), "S { ..a..b }"],
]);

table("postfix", [
  [call(field(a, "f"), b), "(a.f)(b)"],
  [call(field(a, 0), b), "a.0(b)"],
  [call(id, b), "(|x| x)(b)"],
  [call(index(a, b), c), "a[b](c)"],
  [call(call("f", a), b), "f(a)(b)"],
  [method(id, "call"), "(|x| x).call()"],
  [tryOp(binary(a, "+", b)), "(a + b)?"],
  [tryOp(call("f")), "f()?"],
  [field(a, "b", 0, 1, "c"), "a.b.0.1.c"],
  [field(lit.int(1), 0), "(1).0"],
  [field(lit.i32(1), 0), "1i32.0"],
]);

table("operands that extend to the right", [
  [binary(ret(a), "||", b), "(return a) || b"],
  [binary(a, "||", ret(b)), "a || (return b)"],
  [binary(breakLoop(), "+", a), "(break) + a"],
  [ret(binary(a, "+", b)), "return a + b"],
  [ret(ret(a)), "return return a"],
  [breakLoop("outer", binary(a, "+", b)), "break 'outer a + b"],
  [breakLoop(null, loop(empty, "a")), "break ('a: loop {})"],
  [breakLoop(null, method(block([], a, "a"), "f")), "break ('a: {\n    a\n}.f())"],
  [breakLoop("b", loop(empty)), "break 'b (loop {})"],
  // The label is the first token although the value is not the labelled block itself.
  [breakLoop(null, binary(method(block([], a, "a"), "f"), "+", b)), "break ('a: {\n    a\n}.f() + b)"],
  [breakLoop(null, call(method(block([], a, "a"), "f"), b)), "break ('a: {\n    a\n}.f()(b))"],
  [breakLoop(null, index(field(block([], a, "a"), "f"), b)), "break ('a: {\n    a\n}.f[b])"],
  [breakLoop(null, cast(tryOp(loop(empty, "a")), ty.u8)), "break ('a: loop {}? as u8)"],
  [breakLoop(null, binary(loop(empty, "a"), "+", b)), "break ('a: loop {}) + b"],
]);

table("block-like operands", [
  [binary(unsafeBlock(value), "+", b), "(unsafe {\n    a\n}) + b"],
  [binary(b, "+", match(a, [])), "b + match a {}"],
  [binary(select(a, b, c), "+", d), "(if a { b } else { c }) + d"],
  [binary(d, "+", select(a, b, c)), "d + if a { b } else { c }"],
  [cast(match(a, []), ty.u8), "(match a {}) as u8"],
  [index(match(a, []), b), "(match a {})[b]"],
  [call(match(a, []), b), "(match a {})(b)"],
  [range(match(a, []), b), "(match a {})..b"],
  [assign(match(a, []), b), "(match a {}) = b"],
  [method(match(a, []), "f"), "match a {}.f()"],
  [binary(method(match(a, []), "f"), "+", b), "match a {}.f() + b"],
  [binary(macroBraces("m", a), "+", b), "(m! { a }) + b"],
]);

table("struct literals before a body", [
  [ifElse(binary(a, "==", S), empty), "if a == (S {}) {}"],
  [ifElse(method(S, "ok"), empty), "if (S {}).ok() {}"],
  [ifElse(not(S), empty), "if !(S {}) {}"],
  [ifElse(call("f", S), empty), "if f(S {}) {}"],
  [ifElse(index(a, S), empty), "if a[S {}] {}"],
  [match(S, []), "match (S {}) {}"],
  [match(ref(S), []), "match &(S {}) {}"],
  [whileLoop(binary(S, "!=", a), empty), "while (S {}) != a {}"],
  [forLoop(pat.wildcard, S, empty), "for _ in (S {}) {}"],
  [forLoop(pat.wildcard, range(a, block([], b)), empty), "for _ in a..({\n    b\n}) {}"],
  [forLoop(pat.wildcard, range(a, binary(method(value, "f"), "+", b)), empty), "for _ in a..({\n    a\n}.f() + b) {}"],
  [forLoop(pat.wildcard, range(a, loop(empty)), empty), "for _ in a..loop {} {}"],
  [ifElse(letCond(pat.wildcard, S), empty), "if let _ = (S {}) {}"],
  [ifElse(letCond(pat.wildcard, binary(a, "&&", b)), empty), "if let _ = (a && b) {}"],
  [ifElse(letCond(pat.wildcard, binary(a, "==", b)), empty), "if let _ = a == b {}"],
  [ifElse(ret(), empty), "if (return) {}"],
  [ifElse(a, block([], S)), "if a {\n    S {}\n}"],
]);

test("statements: block-like expressions take no semicolon and do not swallow operators", () => {
  expect(printStmt(stmt(match(a, [])))).toBe("match a {}");
  expect(printStmt(stmt(binary(match(a, []), "+", b)))).toBe("(match a {}) + b;");
  expect(printStmt(stmt(method(match(a, []), "f")))).toBe("match a {}.f();");
  expect(() => printStmt({ kind: "expr", expr: a, semi: false })).toThrow("block-like");
});
