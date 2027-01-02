import { assert, unreachable } from "../../support/assert.ts";
import type {
  AssignOp, BinaryOp, Block, Bound, ClosureParam, Cond, Expr, ExprOf, FieldInit, FieldPattern,
  GenericArg, GenericParam, Generics, IfExpr, IntSuffix, Item, LetCond, Lit, LitExpr, MacroArg,
  MacroCall, MacroDelimiter, MatchArm, PatConst, Path, PathExpr, Pattern, Stmt, Type,
  WherePredicate,
} from "./ast.ts";
import { isBlockLike } from "./precedence.ts";

// Constructors for the syntax tree. They fill absent parts and accept a path as text
// ("alloc::vec::Vec"); they make no semantic choice. Names are Rust identifiers already
// (names.ts).

// ---------------------------------------------------------------- paths

/** A path, or its text without generic arguments. */
export type PathLike = Path | string;
/** A type stands for itself in a list of generic arguments. */
export type ArgLike = Type | GenericArg;

/** `a::b`, `::a::b`; generic arguments belong to the last segment. */
export function pathOf(text: string, args: readonly ArgLike[] = []): Path {
  const names = text.split("::");
  const global = names.length > 1 && names[0] === "";
  const parts = global ? names.slice(1) : names;
  const last = parts.length - 1;
  return {
    qself: null,
    global,
    segments: parts.map((name, i) => ({
      name,
      args: i === last && args.length > 0 ? { kind: "angle", args: args.map(genericArg) } : null,
    })),
  };
}

/** `Fn(params) -> ret`. */
export function fnTraitPath(text: string, params: readonly Type[], ret: Type | null = null): Path {
  const plain = pathOf(text);
  const last = plain.segments.length - 1;
  return {
    ...plain,
    segments: plain.segments.map((segment, i) => (i === last ? { ...segment, args: { kind: "paren", params, ret } } : segment)),
  };
}

/** `<self>::rest` or `<self as trait>::rest`. */
export function qualifiedPath(self: Type, trait: PathLike | null, rest: string, args: readonly ArgLike[] = []): Path {
  return { ...pathOf(rest, args), qself: { ty: self, trait: trait === null ? null : toPath(trait) } };
}

/** `args` are for a path given as text; a `Path` carries its own. */
export function toPath(path: PathLike, args: readonly ArgLike[] = []): Path {
  if (typeof path === "string") return pathOf(path, args);
  assert(args.length === 0, "generic arguments are given with a complete path");
  return path;
}

function genericArg(arg: ArgLike): GenericArg {
  switch (arg.kind) {
    case "type":
    case "lifetime":
    case "const":
    case "assoc":
      return arg;
    default:
      // Every other kind is a member of Type; the return type checks it.
      return { kind: "type", ty: arg };
  }
}

export const arg = {
  lifetime: (name: string): GenericArg => ({ kind: "lifetime", name }),
  constant: (value: Expr): GenericArg => ({ kind: "const", value }),
  assoc: (name: string, type: Type): GenericArg => ({ kind: "assoc", name, ty: type }),
} as const;

// ---------------------------------------------------------------- types

const named = (path: PathLike, ...args: readonly ArgLike[]): Type => ({
  kind: "path",
  path: toPath(path, args),
});

export const ty = {
  path: named,
  bool: named("bool"), char: named("char"), str: named("str"),
  i8: named("i8"), i16: named("i16"), i32: named("i32"), i64: named("i64"), isize: named("isize"),
  u8: named("u8"), u16: named("u16"), u32: named("u32"), u64: named("u64"), usize: named("usize"),
  f32: named("f32"), f64: named("f64"),
  self: named("Self"),
  unit: { kind: "unit" } satisfies Type,
  never: { kind: "never" } satisfies Type,
  infer: { kind: "infer" } satisfies Type,
  ref: (inner: Type, lifetime: string | null = null): Type => ({ kind: "ref", mutable: false, lifetime, inner }),
  refMut: (inner: Type, lifetime: string | null = null): Type => ({ kind: "ref", mutable: true, lifetime, inner }),
  tuple: (...elems: readonly Type[]): Type => ({ kind: "tuple", elems }),
  array: (elem: Type, len: number | Expr): Type => ({
    kind: "array",
    elem,
    len: typeof len === "number" ? lit.int(len) : len,
  }),
  slice: (elem: Type): Type => ({ kind: "slice", elem }),
  option: (inner: Type): Type => named("Option", inner),
  impl: (...bounds: readonly Bound[]): Type => ({ kind: "impl", bounds }),
  fnPtr: (params: readonly Type[], ret: Type | null = null): Type => ({ kind: "fnPtr", params, ret }),
} as const;

export const bound = {
  trait: (path: PathLike, ...args: readonly ArgLike[]): Bound => ({
    kind: "trait",
    path: toPath(path, args),
    maybe: false,
  }),
  maybe: (path: PathLike): Bound => ({ kind: "trait", path: toPath(path), maybe: true }),
  lifetime: (name: string): Bound => ({ kind: "lifetime", name }),
} as const;

export const param = {
  lifetime: (name: string, bounds: readonly string[] = []): GenericParam => ({ kind: "lifetime", name, bounds }),
  type: (name: string, bounds: readonly Bound[] = [], fallback: Type | null = null): GenericParam => ({
    kind: "type",
    name,
    bounds,
    fallback,
  }),
  constant: (name: string, type: Type, fallback: Expr | null = null): GenericParam => ({
    kind: "const",
    name,
    ty: type,
    fallback,
  }),
} as const;

export function generics(params: readonly GenericParam[] = [], where: readonly WherePredicate[] = []): Generics {
  return { params, where };
}
export function whereType(type: Type, ...bounds: readonly Bound[]): WherePredicate {
  return { kind: "type", ty: type, bounds };
}

// ---------------------------------------------------------------- literals

type IntValue = number | bigint;

const litExpr = (value: Lit): LitExpr => ({ kind: "lit", lit: value });

function int(value: IntValue, suffix: IntSuffix | null = null): PatConst {
  assert(typeof value === "bigint" || Number.isSafeInteger(value), `not an exact integer: ${value}`);
  const exact = BigInt(value);
  assert(suffix === null || inRange(exact, suffix), `${exact} is out of range for ${suffix}`);
  const magnitude = litExpr({ kind: "int", value: exact < 0n ? -exact : exact, suffix });
  return exact < 0n ? { kind: "unary", op: "-", expr: magnitude } : magnitude;
}

/** The width of `usize` is the target's: a value that fits 64 bits is accepted here. */
function inRange(value: bigint, suffix: IntSuffix): boolean {
  switch (suffix) {
    case "i8":
      return BigInt.asIntN(8, value) === value;
    case "i16":
      return BigInt.asIntN(16, value) === value;
    case "i32":
      return BigInt.asIntN(32, value) === value;
    case "i64":
    case "isize":
      return BigInt.asIntN(64, value) === value;
    case "i128":
      return BigInt.asIntN(128, value) === value;
    case "u8":
      return BigInt.asUintN(8, value) === value;
    case "u16":
      return BigInt.asUintN(16, value) === value;
    case "u32":
      return BigInt.asUintN(32, value) === value;
    case "u64":
    case "usize":
      return BigInt.asUintN(64, value) === value;
    case "u128":
      return BigInt.asUintN(128, value) === value;
    default:
      return unreachable(suffix, "integer suffix");
  }
}

/** Values without a literal become the constants of the primitive type. */
function float(value: number, suffix: "f32" | "f64" | null): PatConst {
  // rustc denies a comparison with `f64::NAN`, which a program may contain.
  const constant = (name: string): PathExpr => path(`core::${suffix ?? "f64"}::${name}`);
  if (Number.isNaN(value)) return constant("NAN");
  // A finite number beyond the range of f32 rounds to infinity; as a literal it is an error.
  const stored = suffix === "f32" ? Math.fround(value) : value;
  if (stored === Infinity) return constant("INFINITY");
  if (stored === -Infinity) return constant("NEG_INFINITY");
  const negative = value < 0 || Object.is(value, -0);
  const magnitude = litExpr({ kind: "float", value: negative ? -value : value, suffix });
  return negative ? { kind: "unary", op: "-", expr: magnitude } : magnitude;
}

/** Literal expressions. Negative numbers become a unary minus, as Rust's grammar has it. */
export const lit = {
  int,
  i8: (value: IntValue): PatConst => int(value, "i8"),
  i16: (value: IntValue): PatConst => int(value, "i16"),
  i32: (value: IntValue): PatConst => int(value, "i32"),
  i64: (value: IntValue): PatConst => int(value, "i64"),
  isize: (value: IntValue): PatConst => int(value, "isize"),
  u8: (value: IntValue): PatConst => int(value, "u8"),
  u16: (value: IntValue): PatConst => int(value, "u16"),
  u32: (value: IntValue): PatConst => int(value, "u32"),
  u64: (value: IntValue): PatConst => int(value, "u64"),
  usize: (value: IntValue): PatConst => int(value, "usize"),
  f32: (value: number): PatConst => float(value, "f32"),
  f64: (value: number): PatConst => float(value, "f64"),
  /** A float literal without a suffix, for a position that gives the type: an `f64`, or what rustc infers. */
  float: (value: number): PatConst => float(value, null),
  bool: (value: boolean): LitExpr => litExpr({ kind: "bool", value }),
  char: (value: string): LitExpr => litExpr({ kind: "char", value }),
  str: (value: string): LitExpr => litExpr({ kind: "str", value }),
  bytes: (bytes: Uint8Array): LitExpr => litExpr({ kind: "byteStr", bytes }),
} as const;

// ---------------------------------------------------------------- expressions

/** A path as an expression: a variable, constant, function or unit variant. */
export function path(target: PathLike, args: readonly ArgLike[] = []): PathExpr {
  return { kind: "path", path: toPath(target, args) };
}
export const unit: Expr = { kind: "tuple", elems: [] };

export const neg = (expr: Expr): Expr => ({ kind: "unary", op: "-", expr });
export const not = (expr: Expr): Expr => ({ kind: "unary", op: "!", expr });
export const deref = (expr: Expr): Expr => ({ kind: "unary", op: "*", expr });
export const ref = (expr: Expr): Expr => ({ kind: "ref", mutable: false, expr, gives: "value" });
export const refMut = (expr: Expr): Expr => ({ kind: "ref", mutable: true, expr, gives: "value" });
export const cast = (expr: Expr, type: Type): Expr => ({ kind: "cast", expr, ty: type });
export const tryOp = (expr: Expr): Expr => ({ kind: "try", expr });

export function binary(left: Expr, op: BinaryOp, right: Expr): Expr {
  return { kind: "binary", op, left, right };
}
export function assign(place: Expr, value: Expr, op: AssignOp = "="): Expr {
  return { kind: "assign", op, place, value };
}

/** `object.name`, `object.0`; several names select through nested fields. */
export function field(object: Expr, ...names: readonly (string | number)[]): Expr {
  return names.reduce<Expr>(
    (inner, name) =>
      typeof name === "number"
        ? { kind: "tupleField", object: inner, index: name }
        : { kind: "field", object: inner, name },
    object,
  );
}
export function index(object: Expr, at: Expr): Expr {
  return { kind: "index", object, index: at };
}

/** A call of a function named by its path, or of a callee expression. */
export function call(callee: Expr | string, ...args: readonly Expr[]): Expr {
  return { kind: "call", callee: typeof callee === "string" ? path(callee) : callee, args };
}
export function method(receiver: Expr, name: string, ...args: readonly Expr[]): ExprOf<"methodCall"> {
  return { kind: "methodCall", receiver, name, typeArgs: [], args };
}
/** `call::<typeArgs>(…)`. */
export function turbofish(target: ExprOf<"methodCall">, ...typeArgs: readonly ArgLike[]): Expr {
  return { ...target, typeArgs: typeArgs.map(genericArg) };
}

function macro(name: PathLike, delimiter: MacroDelimiter, args: readonly (Expr | MacroArg)[]): MacroCall {
  return { kind: "macro", path: toPath(name), delimiter, body: { kind: "args", args: args.map(macroArg) } };
}
function macroArg(value: Expr | MacroArg): MacroArg {
  switch (value.kind) {
    case "expr":
    case "type":
    case "pat":
      return value;
    default:
      // Every other kind is a member of Expr; the return type checks it.
      return { kind: "expr", expr: value };
  }
}
/** `name!(…)`. */
export function macroCall(name: PathLike, ...args: readonly (Expr | MacroArg)[]): MacroCall {
  return macro(name, "paren", args);
}
/** `name! { … }`. */
export function macroBraces(name: PathLike, ...args: readonly (Expr | MacroArg)[]): MacroCall {
  return macro(name, "brace", args);
}
/** `name![…]`. */
export function macroBrackets(name: PathLike, args: readonly (Expr | MacroArg)[]): MacroCall {
  return macro(name, "bracket", args);
}
/** `alloc::vec![…]`. */
export function vec(...elems: readonly Expr[]): MacroCall {
  return macro("alloc::vec", "bracket", elems);
}
/** `alloc::vec![value; len]`. */
export function vecRepeat(value: Expr, len: Expr): MacroCall {
  return { kind: "macro", path: pathOf("alloc::vec"), delimiter: "bracket", body: { kind: "repeat", value, len } };
}
/** `matches!(value, pat if guard)`. */
export function matches(value: Expr, pattern: Pattern, guard: Expr | null = null): MacroCall {
  return macroCall("matches", value, { kind: "pat", pat: pattern, guard });
}

/** A field whose value is the variable of the same name prints as shorthand. */
export function init(name: string, value: Expr = path(name)): FieldInit {
  return { name, value };
}
export function structLit(type: PathLike, fields: readonly FieldInit[], base: Expr | null = null): Expr {
  return { kind: "struct", path: toPath(type), fields, base };
}
export const tuple = (...elems: readonly Expr[]): Expr => ({ kind: "tuple", elems });
export const array = (elems: readonly Expr[]): Expr => ({ kind: "array", elems });
export const repeat = (value: Expr, len: Expr): Expr => ({ kind: "repeat", value, len });
export const range = (lo: Expr | null, hi: Expr | null): Expr => ({ kind: "range", lo, hi, inclusive: false });
export const rangeInclusive = (lo: Expr | null, hi: Expr): Expr => ({ kind: "range", lo, hi, inclusive: true });

// ---------------------------------------------------------------- control flow

export function block(stmts: readonly Stmt[], tail: Expr | null = null, label: string | null = null): Block {
  return { kind: "block", label, stmts, tail };
}
export const unsafeBlock = (body: Block): Expr => ({ kind: "unsafe", block: body });

export function letCond(pattern: Pattern, expr: Expr): LetCond {
  return { kind: "letCond", pat: pattern, expr };
}
export function ifElse(cond: Cond, then: Block, orElse: Block | IfExpr | null = null): IfExpr {
  return { kind: "if", cond, then, orElse };
}
/** `if cond { then } else { orElse }` as a value. */
export function select(cond: Cond, then: Expr, orElse: Expr): IfExpr {
  return ifElse(cond, block([], then), block([], orElse));
}
export function arm(pattern: Pattern, body: Expr, guard: Expr | null = null): MatchArm {
  return { pat: pattern, guard, body };
}
export function match(scrutinee: Expr, arms: readonly MatchArm[]): Expr {
  return { kind: "match", scrutinee, arms };
}
export function loop(body: Block, label: string | null = null): Expr {
  return { kind: "loop", label, body };
}
export function whileLoop(cond: Cond, body: Block, label: string | null = null): Expr {
  return { kind: "while", label, cond, body };
}
export function forLoop(pattern: Pattern, iter: Expr, body: Block, label: string | null = null): Expr {
  return { kind: "for", label, pat: pattern, iter, body };
}
export const breakLoop = (label: string | null = null, value: Expr | null = null): Expr => ({ kind: "break", label, value });
export const continueLoop = (label: string | null = null): Expr => ({ kind: "continue", label });
export const ret = (value: Expr | null = null): Expr => ({ kind: "return", value });

export interface ClosureOptions {
  readonly move?: boolean;
  readonly ret?: Type;
}
export function closure(params: readonly (Pattern | ClosureParam)[], body: Expr, options: ClosureOptions = {}): Expr {
  return {
    kind: "closure",
    move: options.move ?? false,
    params: params.map((p) => ("kind" in p ? { pat: p, ty: null } : p)),
    ret: options.ret ?? null,
    body,
  };
}

// ---------------------------------------------------------------- statements

/** `let` with an identifier or a pattern. */
export function letStmt(target: Pattern | string, value: Expr | null = null, type: Type | null = null): Stmt {
  return { kind: "let", pat: typeof target === "string" ? pat.bind(target) : target, ty: type, init: value };
}
export function letMut(name: string, value: Expr | null = null, type: Type | null = null): Stmt {
  return letStmt(pat.bindMut(name), value, type);
}
/** `let pattern = value else { … };` */
export function letElse(pattern: Pattern, value: Expr, orElse: Block): Stmt {
  return { kind: "letElse", pat: pattern, init: value, orElse };
}
/** An expression statement; a block-like one, of type `()`, takes no semicolon. */
export function stmt(expr: Expr): Stmt {
  return { kind: "expr", expr, semi: !isBlockLike(expr) };
}
/** `expr;` even when block-like, which discards its value. */
export function discard(expr: Expr): Stmt {
  return { kind: "expr", expr, semi: true };
}
export function itemStmt(item: Item): Stmt {
  return { kind: "item", item };
}

// ---------------------------------------------------------------- patterns

const binding = (name: string, byRef: boolean, mutable: boolean, sub: Pattern | null = null): Pattern => ({
  kind: "ident",
  name,
  byRef,
  mutable,
  sub,
});

export const pat = {
  wildcard: { kind: "wildcard" } satisfies Pattern,
  rest: { kind: "rest" } satisfies Pattern,
  bind: (name: string, sub: Pattern | null = null): Pattern => binding(name, false, false, sub),
  bindMut: (name: string): Pattern => binding(name, false, true),
  bindRef: (name: string): Pattern => binding(name, true, false),
  bindRefMut: (name: string): Pattern => binding(name, true, true),
  constant: (value: PatConst): Pattern => ({ kind: "const", value }),
  range: (lo: PatConst | null, hi: PatConst | null): Pattern => ({ kind: "range", lo, hi, inclusive: false }),
  rangeInclusive: (lo: PatConst | null, hi: PatConst): Pattern => ({ kind: "range", lo, hi, inclusive: true }),
  path: (target: PathLike): Pattern => ({ kind: "path", path: toPath(target) }),
  tupleStruct: (target: PathLike, ...elems: readonly Pattern[]): Pattern => ({
    kind: "tupleStruct",
    path: toPath(target),
    elems,
  }),
  struct: (target: PathLike, fields: readonly FieldPattern[], rest = false): Pattern => ({
    kind: "struct",
    path: toPath(target),
    fields,
    rest,
  }),
  tuple: (...elems: readonly Pattern[]): Pattern => ({ kind: "tuple", elems }),
  slice: (...elems: readonly Pattern[]): Pattern => ({ kind: "slice", elems }),
  ref: (inner: Pattern): Pattern => ({ kind: "ref", mutable: false, inner }),
  refMut: (inner: Pattern): Pattern => ({ kind: "ref", mutable: true, inner }),
  or: (alts: readonly Pattern[]): Pattern => ({ kind: "or", alts }),
} as const;

/** A field pattern; without a pattern it binds the field's own name. */
export function fieldPat(name: string, pattern: Pattern = pat.bind(name)): FieldPattern {
  return { name, pat: pattern };
}
