import type { AssignOp, BinaryOp, Block, Cond, Expr, Pattern, Stmt, Type } from "../../../microts/compiler/backend/rust/ast.ts";
import {
  arm, array, assign, binary, block, breakLoop, call, cast, closure, continueLoop, deref, discard, field, forLoop,
  ifElse, index, init, letCond, letStmt, lit, loop, macroBraces, macroCall, match, method, neg, not, pat, path, range,
  rangeInclusive, ref, refMut, ret, stmt, structLit, tryOp, tuple, ty, unsafeBlock, whileLoop,
} from "../../../microts/compiler/backend/rust/build.ts";
import { generator } from "./random-expr.ts";

// Random trees that combine every kind of expression without regard to types. They check
// that each combination is printed as text Rust's parser accepts.

const BINARY: readonly BinaryOp[] = [
  "*", "/", "%", "+", "-", "<<", ">>", "&", "^", "|", "==", "!=", "<", ">", "<=", ">=", "&&", "||",
];
const ASSIGN: readonly AssignOp[] = ["=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<=", ">>="];
const TYPES: readonly Type[] = [ty.u8, ty.path("V", ty.u8), ty.ref(ty.u8), ty.fnPtr([ty.u8], ty.u8)];
const PATTERNS: readonly Pattern[] = [pat.wildcard, pat.bind("z"), pat.ref(pat.bindMut("z"))];
const LEAVES: readonly Expr[] = [path("a"), path("b"), lit.int(1), lit.f64(1.5), path("V::n", [ty.u8])];

export function randomBlocks(seed: number, count: number): Block[] {
  const random = generator(seed);

  const pick = <T>(items: readonly T[]): T => {
    const item = items[random(items.length)];
    if (item === undefined) throw new Error("pick from an empty list");
    return item;
  };
  const label = (): string | null => pick([null, null, "a", "b"]);

  const body = (depth: number, name: string | null = null): Block => {
    const stmts = Array.from({ length: random(3) }, (): Stmt => {
      const make = pick([stmt, stmt, discard, (value: Expr) => letStmt("q", value)]);
      return make(expr(depth - 1));
    });
    return block(stmts, random(2) === 0 ? null : expr(depth - 1), name);
  };
  const cond = (depth: number): Cond => (random(4) === 0 ? letCond(pat.bind("z"), expr(depth)) : expr(depth));

  const expr = (depth: number): Expr => {
    if (depth <= 0) return pick(LEAVES);
    const sub = (): Expr => expr(depth - 1 - random(2));
    const maybe = (): Expr | null => (random(3) === 0 ? sub() : null);
    const inner = (): Block => body(depth - 1);
    const forms: readonly (() => Expr)[] = [
      () => binary(sub(), pick(BINARY), sub()),
      () => binary(sub(), pick(BINARY), sub()),
      () => binary(sub(), pick(BINARY), sub()),
      () => pick([neg, not, deref, ref, refMut, tryOp])(sub()),
      () => cast(sub(), pick(TYPES)),
      () => assign(sub(), sub(), pick(ASSIGN)),
      () => field(sub(), pick(["x", 0])),
      () => index(sub(), sub()),
      () => call(sub(), sub()),
      () => method(sub(), "f", sub()),
      () => method(sub(), "f"),
      () => pick([macroCall, macroBraces])("m", sub()),
      () => structLit("S", [init("x", sub())], maybe()),
      () => pick([tuple, (...elems: readonly Expr[]) => array(elems)])(sub(), sub()),
      () => range(maybe(), maybe()),
      () => rangeInclusive(maybe(), sub()),
      () => body(depth - 1, label()),
      () => unsafeBlock(inner()),
      () => ifElse(cond(depth - 1), inner(), pick([null, inner(), ifElse(cond(depth - 1), inner())])),
      () => match(sub(), [arm(pick(PATTERNS), sub(), maybe()), arm(pat.wildcard, sub())]),
      () => loop(inner(), label()),
      () => whileLoop(cond(depth - 1), inner(), label()),
      () => forLoop(pick(PATTERNS), sub(), inner(), label()),
      () => breakLoop(label(), maybe()),
      () => continueLoop(label()),
      () => ret(maybe()),
      () => closure([pick(PATTERNS)], sub(), { move: random(2) === 0 }),
      () => closure([], inner(), { ret: ty.u8 }),
    ];
    return pick(forms)();
  };

  return Array.from({ length: count }, () => body(1 + random(5)));
}
