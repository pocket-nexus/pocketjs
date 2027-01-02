// What the emitter promises about the form of its output, as searches in the Rust syntax
// tree: each gives the places that break a promise.

import type { Block, Expr, FnItem, Item, Pattern, Stmt, Type } from "../../../microts/compiler/backend/rust/ast.ts";
import { printExpr } from "../../../microts/compiler/backend/rust/print.ts";
import { sourceOfCopy } from "../../../microts/compiler/backend/rust/text-forms.ts";
import { forEachExpr, forEachRoot, mapParts, type Mapper, variableOf } from "../../../microts/compiler/backend/rust/rust-walk.ts";

/** A function of the output with its body. */
export interface Body {
  readonly name: string;
  /** The trait that the function implements. */
  readonly trait: string | null;
  readonly fn: FnItem;
  readonly block: Block;
}

/** Every function with a body, those of the implementations included. */
export function bodiesOf(items: readonly Item[], trait: string | null = null): readonly Body[] {
  return items.flatMap((item): readonly Body[] => {
    if (item.kind === "fn") return item.body === null ? [] : [{ name: item.name, trait, fn: item, block: item.body }];
    if (item.kind !== "impl" && item.kind !== "trait") return [];
    const implemented = item.kind === "impl" ? (item.trait?.segments.at(-1)?.name ?? null) : null;
    return bodiesOf(item.items.filter((inner): inner is FnItem => inner.kind === "fn"), implemented);
  });
}

/** Shared ownership, checks at run time of what is borrowed, and raw memory. */
const FORBIDDEN: ReadonlySet<string> = new Set(["Rc", "Arc", "RefCell", "Cell", "UnsafeCell", "OnceCell", "Weak", "ManuallyDrop", "MaybeUninit", "transmute"]);

/** `unsafe`, and names of the standard library that stand for an ownership the program does not have. `declared` are the types of the program. */
export function forbidden({ block }: Body, declared: ReadonlySet<string> = new Set()): readonly string[] {
  const found: string[] = [];
  const isForbidden = (name: string): boolean => FORBIDDEN.has(name) && !declared.has(name);
  forEachRoot(block, (root) => void (isForbidden(root) && found.push(root)));
  forEachExpr(block, (expr) => {
    if (expr.kind === "unsafe") found.push("an unsafe block");
    if (expr.kind === "path" && expr.path.segments.some(({ name }) => isForbidden(name))) found.push(printExpr(expr));
    if (expr.kind === "cast" && expr.ty.kind === "fnPtr") found.push(printExpr(expr));
  });
  return found;
}

/** The functions of the runtime and the methods of `core` that take an operation and run it at once. */
const TAKES_OPERATION: ReadonlySet<string> = new Set(["sort_by", "map", "find_map", "any"]);

/** Closures that are values: the comparison of a sort and the conversion of an element are not. */
export function closureValues({ block }: Body): readonly string[] {
  const all: Expr[] = [];
  const operands = new Set<Expr>();
  forEachExpr(block, (expr) => {
    if (expr.kind === "closure") all.push(expr);
    if (TAKES_OPERATION.has(calledName(expr) ?? "")) for (const arg of argumentsOf(expr)) operands.add(arg);
  });
  return all.filter((expr) => !operands.has(expr)).map(printExpr);
}

/** The last name of a called function or method. */
function calledName(expr: Expr): string | undefined {
  if (expr.kind === "methodCall") return expr.name;
  return expr.kind === "call" && expr.callee.kind === "path" ? expr.callee.path.segments.at(-1)?.name : undefined;
}

const argumentsOf = (expr: Expr): readonly Expr[] => (expr.kind === "call" || expr.kind === "methodCall" ? expr.args : []);

/** The traits that are the `Clone` of a type: what `derive` writes for the types that do not hold themselves. */
export const COPIES: ReadonlySet<string> = new Set(["Copies", "CopyChain"]);

const CLONING: ReadonlySet<string> = new Set(["clone", "to_vec", "to_owned", "to_string", "clone_from", "clone_from_slice"]);

/**
 * The calls that duplicate a value with an allocation. `texts` are those that make an
 * owned text of a lent one, and `elements` those that duplicate each element of an array, of
 * either kind.
 */
export function clonesIn({ block }: Body): { readonly values: number; readonly texts: number; readonly elements: number } {
  let values = 0;
  let texts = 0;
  let elements = 0;
  forEachExpr(block, (expr) => {
    if (expr.kind === "methodCall" && expr.name === "cloned") elements++;
    if (expr.kind === "methodCall" && CLONING.has(expr.name)) values++;
    const text = sourceOfCopy(expr);
    // The text of an enum value is a constant of the program.
    if (text !== null && text.kind !== "text" && calledName(text) !== "enum_name") texts++;
  });
  return { values, texts, elements };
}

/**
 * Values that are built to be added to another one: a `format` that `append` takes alone, a
 * text that is built again with itself in front, a loop that pushes what an array holds, and
 * the array of removed elements that a statement drops.
 */
export function builtToBeAdded({ block }: Body): readonly string[] {
  const found: string[] = [];
  const isFormat = (expr: Expr | undefined): expr is Extract<Expr, { readonly kind: "call" }> => expr?.kind === "call" && calledName(expr) === "format";
  const partsOf = (expr: Expr): readonly Expr[] => {
    const parts = argumentsOf(expr).at(-1);
    return parts?.kind === "tuple" ? parts.elems : [];
  };
  const inExpr = (expr: Expr): void => {
    if (expr.kind === "call" && calledName(expr) === "append") {
      const [only, ...more] = partsOf(expr);
      if (only?.kind === "ref" && more.length === 0 && isFormat(only.expr)) found.push(printExpr(expr));
    }
    if (expr.kind === "assign" && isFormat(expr.value)) {
      const [first, ...rest] = partsOf(expr.value).map(printExpr);
      const place = printExpr(expr.place);
      if (rest.length > 0 && first === `&${place}` && !rest.some((part) => part.includes(place))) found.push(printExpr(expr));
    }
    if (expr.kind === "for" && expr.pat.kind === "ident" && expr.label === null && !isBuiltByCall(expr.iter)) {
      const [only, ...more] = expr.body.stmts;
      const push = more.length === 0 && only?.kind === "expr" && only.expr.kind === "methodCall" && only.expr.name === "push" ? only.expr : null;
      const isIndexed = push !== null && printExpr(push.receiver).includes("[");
      if (push !== null && !isIndexed && variableOf(push.args[0] ?? push) === expr.pat.name) found.push(printExpr(expr));
    }
  };
  forEachExpr(block, inExpr);
  forEachStmt(block, (stmt) => {
    const name = stmt.kind === "expr" ? calledName(stmt.expr) : undefined;
    if (stmt.kind === "expr" && (name === "splice" || name === "remove_range")) found.push(printExpr(stmt.expr));
  });
  return found;
}

/** The elements are those of a call, which can write the array they are added to. */
function isBuiltByCall(iter: Expr): boolean {
  return iter.kind === "methodCall" ? isBuiltByCall(iter.receiver) : iter.kind === "call";
}

/** A loop that begins or ends with its only exit is a `while`. */
export function looseLoops({ block }: Body): readonly string[] {
  const found: string[] = [];
  const isExit = (branch: Expr | null, label: string | null): boolean => {
    if (branch?.kind !== "block" || branch.stmts.length !== 1 || branch.tail !== null) return false;
    const [only] = branch.stmts;
    return only?.kind === "expr" && only.expr.kind === "break" && (only.expr.label === null || only.expr.label === label);
  };
  forEachExpr(block, (expr) => {
    if (expr.kind === "while" && expr.cond.kind === "lit") found.push("while true");
    if (expr.kind !== "loop") return;
    const [first] = expr.body.stmts;
    const test = first?.kind === "expr" ? first.expr : null;
    if (test?.kind === "if" && test.cond.kind !== "letCond" && isExit(test.then, expr.label)) found.push(printExpr(test));
  });
  return found;
}

/**
 * Variables that only give a second name, where neither is written: a copy of a number, and
 * a variable without a name in the source that holds a literal or another variable.
 */
export function renames({ block, fn }: Body, isTemporary: (name: string) => boolean): readonly string[] {
  const mutable = new Set<string>();
  const inPattern = (pattern: Pattern): void => {
    if (pattern.kind === "ident" && pattern.mutable && !pattern.byRef) mutable.add(pattern.name);
  };
  for (const param of fn.params) inPattern(param.pat);
  const lets: Extract<Stmt, { readonly kind: "let" }>[] = [];
  forEachStmt(block, (stmt) => {
    if (stmt.kind !== "let") return;
    inPattern(stmt.pat);
    lets.push(stmt);
  });
  const uses = new Map<string, number>();
  forEachExpr(block, (expr) => {
    const name = variableOf(expr);
    if (name !== null) uses.set(name, (uses.get(name) ?? 0) + 1);
  });
  return lets.flatMap(({ pat, ty, init }) => {
    if (pat.kind !== "ident" || init === null || mutable.has(pat.name)) return [];
    const source = variableOf(init);
    // A literal that is used at several places has a name for them.
    if (init.kind === "lit" && uses.get(pat.name) !== 1) return [];
    if (init.kind !== "lit" && (source === null || source === "None" || mutable.has(source))) return [];
    const isCopy = ty !== null && isNumber(ty) && source !== null;
    return isTemporary(pat.name) || isTemporary(source ?? "") || isCopy ? [`let ${pat.name} = ${printExpr(init)}`] : [];
  });
}

const NUMBERS: ReadonlySet<string> = new Set(["i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64", "usize", "f32", "f64", "bool"]);
const isNumber = (ty: Type): boolean => ty.kind === "path" && NUMBERS.has(ty.path.segments[0]?.name ?? "");

/** Variables that are declared without a value, although one statement behind it gives it in every branch. */
export function lateValues({ block }: Body): readonly string[] {
  const found: string[] = [];
  const inBlock = (stmts: readonly Stmt[]): void => {
    for (const [i, stmt] of stmts.entries()) {
      const next = stmts[i + 1];
      if (stmt.kind !== "let" || stmt.init !== null || stmt.pat.kind !== "ident" || next?.kind !== "expr") continue;
      if (assigns(next.expr, stmt.pat.name)) found.push(`let ${stmt.pat.name};`);
    }
  };
  forEachExpr(block, (expr) => void (expr.kind === "block" && inBlock(expr.stmts)));
  return found;
}

/** Every path through the expression ends with an assignment of the variable. */
function assigns(expr: Expr | null, name: string): boolean {
  switch (expr?.kind) {
    case "assign":
      return expr.op === "=" && variableOf(expr.place) === name;
    case "block": {
      const last = expr.stmts.at(-1);
      return expr.label === null && expr.tail === null && last?.kind === "expr" && assigns(last.expr, name);
    }
    case "if":
      return assigns(expr.then, name) && assigns(expr.orElse, name);
    case "match":
      return expr.arms.every(({ body }) => assigns(body, name));
    default:
      return false;
  }
}

/** A conversion to the type the value has, a reference that is followed at once, a condition that is negated twice or compared with a boolean. */
export function detours({ block }: Body): readonly string[] {
  const found: string[] = [];
  const isBoolean = (expr: Expr): boolean => expr.kind === "lit" && expr.lit.kind === "bool";
  const isNegatedTwice = (cond: Expr): boolean => cond.kind === "unary" && cond.op === "!" && cond.expr.kind === "unary" && cond.expr.op === "!";
  forEachExpr(block, (expr) => {
    const isSameCast = expr.kind === "cast" && expr.expr.kind === "cast" && printExpr({ ...expr, expr: { kind: "tuple", elems: [] } }) === printExpr({ ...expr.expr, expr: { kind: "tuple", elems: [] } });
    const isRoundTrip = expr.kind === "unary" && expr.op === "*" && expr.expr.kind === "ref";
    const isCompared = expr.kind === "binary" && (expr.op === "==" || expr.op === "!=") && (isBoolean(expr.left) || isBoolean(expr.right));
    if (isSameCast || isRoundTrip || isCompared || isNegatedTwice(expr)) found.push(printExpr(expr));
  });
  return found;
}

function forEachStmt(block: Block, fn: (stmt: Stmt) => void): void {
  const visit: Mapper = (expr) => {
    if (expr.kind === "block") expr.stmts.forEach(fn);
    return mapParts(expr, visit);
  };
  visit(block);
}
