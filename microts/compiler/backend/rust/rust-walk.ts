// Traversal of the bodies of functions: the expressions and statements of the Rust syntax
// tree. A mapper returns the node it was given when no part of it changed, so a fact that
// is recorded for a node stays valid.

import { unreachable } from "../../support/assert.ts";
import type { AssocItem, Block, Cond, Expr, IfExpr, Item, MacroArg, MatchArm, Path, Pattern, Stmt, Type } from "./ast.ts";

export type Mapper = (expr: Expr) => Expr;

/**
 * Applies `map` to the expressions a node has as direct parts, in the order of the source.
 * A block is an expression too: the body of a loop and the branches of an `if` are given
 * to `map` whole. Where Rust needs a block, another result is put into one.
 */
export function mapParts(expr: Expr, map: Mapper): Expr {
  switch (expr.kind) {
    case "lit":
    case "text":
    case "path":
    case "continue":
      return expr;
    case "unary":
    case "ref":
    case "cast":
    case "try": {
      const inner = map(expr.expr);
      return inner === expr.expr ? expr : { ...expr, expr: inner };
    }
    case "binary": {
      const left = map(expr.left);
      const right = map(expr.right);
      return left === expr.left && right === expr.right ? expr : { ...expr, left, right };
    }
    case "assign": {
      const place = map(expr.place);
      const value = map(expr.value);
      return place === expr.place && value === expr.value ? expr : { ...expr, place, value };
    }
    case "field":
    case "tupleField": {
      const object = map(expr.object);
      return object === expr.object ? expr : { ...expr, object };
    }
    case "index": {
      const object = map(expr.object);
      const index = map(expr.index);
      return object === expr.object && index === expr.index ? expr : { ...expr, object, index };
    }
    case "call": {
      const callee = map(expr.callee);
      const args = mapAll(expr.args, map);
      return callee === expr.callee && args === expr.args ? expr : { ...expr, callee, args };
    }
    case "methodCall": {
      const receiver = map(expr.receiver);
      const args = mapAll(expr.args, map);
      return receiver === expr.receiver && args === expr.args ? expr : { ...expr, receiver, args };
    }
    case "macro": {
      const { body } = expr;
      if (body.kind === "repeat") {
        const value = map(body.value);
        const len = map(body.len);
        return value === body.value && len === body.len ? expr : { ...expr, body: { ...body, value, len } };
      }
      const args = changed(body.args, (arg) => mapMacroArg(arg, map));
      return args === body.args ? expr : { ...expr, body: { ...body, args } };
    }
    case "struct": {
      const fields = changed(expr.fields, (field) => {
        const value = map(field.value);
        return value === field.value ? field : { ...field, value };
      });
      const base = optional(expr.base, map);
      return fields === expr.fields && base === expr.base ? expr : { ...expr, fields, base };
    }
    case "tuple":
    case "array": {
      const elems = mapAll(expr.elems, map);
      return elems === expr.elems ? expr : { ...expr, elems };
    }
    case "repeat": {
      const value = map(expr.value);
      const len = map(expr.len);
      return value === expr.value && len === expr.len ? expr : { ...expr, value, len };
    }
    case "range": {
      const lo = optional(expr.lo, map);
      const hi = optional(expr.hi, map);
      return lo === expr.lo && hi === expr.hi ? expr : { ...expr, lo, hi };
    }
    case "block":
      return mapBlock(expr, map);
    case "unsafe": {
      const block = mapBody(expr.block, map);
      return block === expr.block ? expr : { ...expr, block };
    }
    case "if":
      return mapIf(expr, map);
    case "match": {
      const scrutinee = map(expr.scrutinee);
      const arms = changed(expr.arms, (arm) => mapArm(arm, map));
      return scrutinee === expr.scrutinee && arms === expr.arms ? expr : { ...expr, scrutinee, arms };
    }
    case "loop": {
      const body = mapBody(expr.body, map);
      return body === expr.body ? expr : { ...expr, body };
    }
    case "while": {
      const cond = mapCond(expr.cond, map);
      const body = mapBody(expr.body, map);
      return cond === expr.cond && body === expr.body ? expr : { ...expr, cond, body };
    }
    case "for": {
      const iter = map(expr.iter);
      const body = mapBody(expr.body, map);
      return iter === expr.iter && body === expr.body ? expr : { ...expr, iter, body };
    }
    case "break":
    case "return": {
      const value = optional(expr.value, map);
      return value === expr.value ? expr : { ...expr, value };
    }
    case "closure": {
      const body = map(expr.body);
      return body === expr.body ? expr : { ...expr, body };
    }
    default:
      return unreachable(expr, "expression");
  }
}

/** Applies `map` to the statements and the value of a block. */
export function mapBlock(block: Block, map: Mapper): Block {
  const stmts = changed(block.stmts, (stmt) => mapStmt(stmt, map));
  const tail = optional(block.tail, map);
  return stmts === block.stmts && tail === block.tail ? block : { ...block, stmts, tail };
}

export function mapStmt(stmt: Stmt, map: Mapper): Stmt {
  switch (stmt.kind) {
    case "let": {
      const init = optional(stmt.init, map);
      return init === stmt.init ? stmt : { ...stmt, init };
    }
    case "letElse": {
      const init = map(stmt.init);
      const orElse = mapBody(stmt.orElse, map);
      return init === stmt.init && orElse === stmt.orElse ? stmt : { ...stmt, init, orElse };
    }
    case "expr": {
      const expr = map(stmt.expr);
      return expr === stmt.expr ? stmt : { ...stmt, expr };
    }
    case "item":
    case "empty":
      return stmt;
    default:
      return unreachable(stmt, "statement");
  }
}

/** Applies `map` to the bodies and values of an item, and of the items in it. */
export function mapItem(item: Item, map: Mapper): Item {
  switch (item.kind) {
    case "fn":
    case "const":
    case "typeAlias":
    case "macroItem":
      return mapAssocItem(item, map);
    case "static":
      return { ...item, value: map(item.value) };
    case "impl":
    case "trait":
      return { ...item, items: item.items.map((inner) => mapAssocItem(inner, map)) };
    case "mod":
      return { ...item, items: item.items && item.items.map((inner) => mapItem(inner, map)) };
    case "enum":
      return { ...item, variants: item.variants.map((each) => ({ ...each, discriminant: optional(each.discriminant, map) })) };
    case "use":
    case "externCrate":
    case "struct":
      return item;
    default:
      return unreachable(item, "item");
  }
}

function mapAssocItem(item: AssocItem, map: Mapper): AssocItem {
  switch (item.kind) {
    case "fn":
      return { ...item, body: item.body && mapBody(item.body, map) };
    case "const":
      return { ...item, value: optional(item.value, map) };
    case "macroItem": {
      const call = map(item.call);
      return call.kind === "macro" ? { ...item, call } : item;
    }
    case "typeAlias":
      return item;
    default:
      return unreachable(item, "item");
  }
}

const mapBody = (body: Block, map: Mapper): Block => asBlock(map(body));

function asBlock(expr: Expr): Block {
  return expr.kind === "block" ? expr : { kind: "block", label: null, stmts: [], tail: expr };
}

function mapIf(expr: IfExpr, map: Mapper): IfExpr {
  const cond = mapCond(expr.cond, map);
  const then = mapBody(expr.then, map);
  const mapped = optional(expr.orElse, map);
  const orElse = mapped === null || mapped.kind === "if" ? mapped : asBlock(mapped);
  return cond === expr.cond && then === expr.then && orElse === expr.orElse ? expr : { ...expr, cond, then, orElse };
}

function mapCond(cond: Cond, map: Mapper): Cond {
  if (cond.kind !== "letCond") return map(cond);
  const expr = map(cond.expr);
  return expr === cond.expr ? cond : { ...cond, expr };
}

function mapArm(arm: MatchArm, map: Mapper): MatchArm {
  const guard = optional(arm.guard, map);
  const body = map(arm.body);
  return guard === arm.guard && body === arm.body ? arm : { ...arm, guard, body };
}

function mapMacroArg(arg: MacroArg, map: Mapper): MacroArg {
  if (arg.kind !== "expr") return arg;
  const expr = map(arg.expr);
  return expr === arg.expr ? arg : { ...arg, expr };
}

const optional = (expr: Expr | null, map: Mapper): Expr | null => (expr === null ? null : map(expr));
const mapAll = (exprs: readonly Expr[], map: Mapper): readonly Expr[] => changed(exprs, map);

/** The list itself when `map` changes no element. */
function changed<T>(list: readonly T[], map: (item: T) => T): readonly T[] {
  let out: T[] | null = null;
  for (const [i, item] of list.entries()) {
    const next = map(item);
    if (next !== item && out === null) out = list.slice(0, i);
    out?.push(next);
  }
  return out ?? list;
}

/** Applies `map` to every pattern of a body that can bind a variable: those of `let`, conditions, arms and loops. */
export function mapPatterns(body: Block, map: (pattern: Pattern) => Pattern): Block {
  const inCond = (cond: Cond): Cond => (cond.kind === "letCond" ? { ...cond, pat: map(cond.pat) } : cond);
  const inExpr: Mapper = (expr) => {
    if (expr.kind === "block") return inBlock(expr);
    const inner = mapParts(expr, inExpr);
    switch (inner.kind) {
      case "if":
      case "while":
        return inner.cond.kind === "letCond" ? { ...inner, cond: inCond(inner.cond) } : inner;
      case "for":
        return { ...inner, pat: map(inner.pat) };
      case "match":
        return { ...inner, arms: inner.arms.map((arm) => ({ ...arm, pat: map(arm.pat) })) };
      // No other expression binds a variable outside the blocks in it.
      default:
        return inner;
    }
  };
  const inStmt = (stmt: Stmt): Stmt => {
    const inner = mapStmt(stmt, inExpr);
    return inner.kind === "let" || inner.kind === "letElse" ? { ...inner, pat: map(inner.pat) } : inner;
  };
  const inBlock = (block: Block): Block => ({ ...block, stmts: block.stmts.map(inStmt), tail: block.tail === null ? null : inExpr(block.tail) });
  return inBlock(body);
}

/** Applies `map` to the variables a pattern binds. */
export function mapBound(pattern: Pattern, map: (bound: Extract<Pattern, { readonly kind: "ident" }>) => Pattern): Pattern {
  switch (pattern.kind) {
    case "ident":
      return map(pattern);
    case "tupleStruct":
    case "tuple":
    case "slice":
      return { ...pattern, elems: pattern.elems.map((elem) => mapBound(elem, map)) };
    case "struct":
      return { ...pattern, fields: pattern.fields.map((field) => ({ ...field, pat: mapBound(field.pat, map) })) };
    case "ref":
      return { ...pattern, inner: mapBound(pattern.inner, map) };
    case "or":
    case "wildcard":
    case "rest":
    case "const":
    case "text":
    case "range":
    case "path":
      return pattern;
    default:
      return unreachable(pattern, "pattern");
  }
}

/** A block and every expression below it, a node before its parts. */
export function forEachExpr(block: Block, fn: (expr: Expr) => void): void {
  const visit: Mapper = (expr) => {
    fn(expr);
    mapParts(expr, visit);
    return expr;
  };
  visit(block);
}

/** The calls of an expression that is no block. */
export function forEachCall(expr: Expr, fn: (call: Expr) => void): void {
  const visit: Mapper = (each) => {
    if (each.kind === "call") fn(each);
    return mapParts(each, visit);
  };
  visit(expr);
}

/** The first name of every path of a body, in expressions, macro calls and types. Macros have names of their own. */
export function forEachRoot(body: Block, fn: (name: string, isMacro: boolean) => void): void {
  const inPath = ({ qself, segments }: Path, isMacro = false): void => {
    const [first] = segments;
    if (first !== undefined) fn(first.name, isMacro);
    if (qself !== null) inType(qself.ty);
    for (const { args } of segments) for (const arg of args?.kind === "angle" ? args.args : []) if (arg.kind === "type") inType(arg.ty);
  };
  const inType = (type: Type): void => {
    switch (type.kind) {
      case "path":
        return inPath(type.path);
      case "ref":
        return inType(type.inner);
      case "tuple":
        return type.elems.forEach(inType);
      case "array":
      case "slice":
        return inType(type.elem);
      case "fnPtr":
        for (const param of type.params) inType(param);
        if (type.ret !== null) inType(type.ret);
        return;
      case "unit":
      case "never":
      case "infer":
      case "impl":
        return;
      default:
        return unreachable(type, "type");
    }
  };
  forEachExpr(body, (expr) => {
    if (expr.kind === "path" || expr.kind === "macro" || expr.kind === "struct") inPath(expr.path, expr.kind === "macro");
    if (expr.kind === "cast") inType(expr.ty);
    if (expr.kind === "block") for (const stmt of expr.stmts) if (stmt.kind === "let" && stmt.ty !== null) inType(stmt.ty);
  });
}

/** The name of the variable an expression is, or null. A constant or a unit variant of one segment counts as one. */
export function variableOf(expr: Expr): string | null {
  if (expr.kind !== "path" || expr.path.qself !== null || expr.path.global) return null;
  const [only] = expr.path.segments;
  return expr.path.segments.length === 1 && only !== undefined && only.args === null ? only.name : null;
}

/** Whether an expression is the path of these names, whatever types it is given. */
export function isPath(expr: Expr, ...segments: readonly string[]): boolean {
  if (expr.kind !== "path") return false;
  const { path } = expr;
  return path.segments.length === segments.length && segments.every((name, i) => path.segments[i]?.name === name);
}

/** A call of a function by its path. */
export type NamedCall = Extract<Expr, { readonly kind: "call" }> & { readonly callee: Extract<Expr, { readonly kind: "path" }> };

/** Whether an expression calls the function with this path, written as in Rust without types. */
export function isCallOf(expr: Expr, target: string): expr is NamedCall {
  return expr.kind === "call" && isPath(expr.callee, ...target.split("::"));
}
