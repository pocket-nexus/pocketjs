// Texts. `format` builds a text of its parts and `append` adds the parts to a text that is
// there, so a text that is built to be a part of another one is not needed: its parts take
// its place. A text that the program knows is there without an owned one.

import type { Block, Expr, Stmt, TextExpr } from "./ast.ts";
import { assign, block, call, ref, stmt as statement } from "./build.ts";
import { RUNTIME, textTuple } from "./runtime-abi.ts";
import { forEachExpr, isCallOf, mapParts, type Mapper, mapStmt, variableOf } from "./rust-walk.ts";
import { type Access, type BodyFacts, Evaluation, independent } from "./shape-effects.ts";
import { exclusiveTo, referent, samePlace } from "./shape-place.ts";
import { leaves } from "./shape-value.ts";
import { givenText, isOwnedType, lentType, literal, ownedLiteral, sourceOfCopy } from "./text-forms.ts";

// ---------------------------------------------------------------- parts of a text

/** `place = format((&place, …))` adds the other parts to the text that is there. */
export function appended(facts: BodyFacts, { place, value, op }: Extract<Expr, { readonly kind: "assign" }>): Expr | null {
  if (op !== "=" || !isCallOf(value, RUNTIME.format)) return null;
  const [first, ...rest] = partsOf(value);
  if (first === undefined || rest.length === 0 || first.kind === "text" || !samePlace(place, referent(first))) return null;
  const target = exclusiveTo(place);
  return rest.every((part) => isApart(facts, part, target)) ? call(RUNTIME.appendText, target, textTuple(rest)) : null;
}

/** Whether the evaluation of an expression, and what its value refers to, are apart from a place that is written. */
export function isApart(facts: BodyFacts, expr: Expr, target: Expr): boolean {
  const writes = accessesOf(facts, target).map((access): Access => ({ ...access, use: "exclusive" }));
  return accessesOf(facts, expr).every((access) => writes.every((write) => independent(access, write)));
}

function accessesOf(facts: BodyFacts, expr: Expr): readonly Access[] {
  const evaluation = new Evaluation(facts);
  evaluation.inside(expr);
  return evaluation.effects().accesses;
}

/** The statements that add a value to a text. `gains`: they make a text less than the value does. */
export function appendedTo(target: Expr, value: Expr): { readonly stmts: readonly Stmt[]; readonly gains: boolean } {
  const append = (...parts: readonly Expr[]) => statement(call(RUNTIME.appendText, target, textTuple(parts)));
  const text = ownedLiteral(value);
  if (text !== null) return { stmts: text === "" ? [] : [append(literal(text, "given"))], gains: true };
  const parts = madeOf(value);
  return parts === null ? { stmts: [append(ref(value))], gains: false } : { stmts: [append(...parts)], gains: true };
}

/** The references a new text is made of: the parts of a `format`, and the text another one is a copy of. */
function madeOf(text: Expr): readonly Expr[] | null {
  if (isCallOf(text, RUNTIME.format)) return partsOf(text);
  const known = ownedLiteral(text);
  const source = known === null ? sourceOfCopy(text) : literal(known, "lent");
  return source && [givenText(source)];
}

/** A call of `format` or `append` without a part that is a text built for it. Null where it has none. */
export function flattened(facts: BodyFacts, expr: Extract<Expr, { readonly kind: "call" }>): Expr | null {
  if (!isCallOf(expr, RUNTIME.appendText) && !isCallOf(expr, RUNTIME.format)) return null;
  const given = partsOf(expr);
  const parts: Expr[] = [];
  let isChanged = false;
  for (const [i, part] of given.entries()) {
    const inner = part.kind === "ref" ? madeOf(part.expr) : null;
    // The parts of the inner text are read when the outer one is built, behind the evaluation of what follows.
    const isFree = inner !== null && given.slice(i + 1).every((later) => inner.every((each) => commutes(facts, each, later)));
    if (inner === null || !isFree) parts.push(part);
    else {
      isChanged = true;
      parts.push(...inner);
    }
  }
  return isChanged ? { ...expr, args: [...expr.args.slice(0, -1), textTuple(joined(parts))] } : null;
}

/** The evaluation of `later` changes nothing that `part` refers to. */
function commutes(facts: BodyFacts, part: Expr, later: Expr): boolean {
  const held = accessesOf(facts, part).map((access): Access => ({ ...access, use: access.use === "exclusive" ? "exclusive" : "shared" }));
  return accessesOf(facts, later).every((access) => held.every((each) => independent(each, access)));
}

/** The references a call of `format` or `append` is given, those inside groups included. */
function partsOf({ args }: Extract<Expr, { readonly kind: "call" }>): readonly Expr[] {
  const parts = args.at(-1);
  if (parts?.kind !== "tuple") return [];
  return parts.elems.flatMap((part) => (part.kind === "ref" && isCallOf(part.expr, RUNTIME.textGroup) ? partsOf(part.expr) : [part]));
}

/** Neighbours that are known texts are one. */
function joined(parts: readonly Expr[]): readonly Expr[] {
  const out: Expr[] = [];
  for (const part of parts) {
    const last = out.at(-1);
    if (part.kind === "text" && last?.kind === "text") out[out.length - 1] = literal(last.text + part.text, "given");
    else out.push(part);
  }
  return out;
}

// ---------------------------------------------------------------- variables that hold known texts

/**
 * A variable whose every value is a text the program knows, and that is only looked at, is
 * a `Str`. One that the body moves, writes in place or stores a reference to stays a `Text`.
 */
export function withKnownTexts(body: Block, facts: BodyFacts): Block {
  const names = new Set<string>();
  const refused = new Set<string>();
  const uses = new Map<string, number>();
  const value = (name: string, expr: Expr | null): void => void (expr !== null && asLent(expr) === null && refused.add(name));
  const inStmt = (stmt: Stmt): Stmt => {
    if (stmt.kind === "let" && stmt.pat.kind === "ident" && !stmt.pat.byRef && stmt.ty !== null && isOwnedType(stmt.ty)) {
      names.add(stmt.pat.name);
      value(stmt.pat.name, stmt.init);
    }
    // The reference a stored variable holds has the type of a reference to a `Text`.
    if (stmt.kind === "let" && stmt.pat.kind === "ident" && facts.stored.has(stmt.pat.name) && stmt.init !== null) refuseAll(stmt.init);
    return mapStmt(stmt, visit);
  };
  const refuseAll = (expr: Expr): void => forEachExpr(block([], expr), (each) => void refused.add(variableOf(each) ?? ""));
  const visit: Mapper = (expr) => {
    const looked = lookedAt(expr);
    if (looked !== null) {
      uses.set(looked, (uses.get(looked) ?? 0) + 1);
      return expr;
    }
    const name = variableOf(expr);
    if (name !== null) refused.add(name);
    if (expr.kind === "block") {
      expr.stmts.forEach(inStmt);
      if (expr.tail !== null) visit(expr.tail);
      return expr;
    }
    if (expr.kind === "assign" && expr.op === "=") {
      const target = variableOf(expr.place);
      if (target !== null) {
        if (facts.stored.has(target)) refuseAll(expr.value);
        value(target, expr.value);
        visit(expr.value);
        return expr;
      }
    }
    return mapParts(expr, visit);
  };
  visit(body);
  const known = new Set([...names].filter((name) => !refused.has(name)));
  return known.size === 0 ? body : lent(body, known, facts, uses);
}

/** The variable an expression looks at through a reference to it. */
function lookedAt(expr: Expr): string | null {
  return expr.kind === "ref" && !expr.mutable ? variableOf(expr.expr) : null;
}

function lent(body: Block, known: ReadonlySet<string>, facts: BodyFacts, uses: ReadonlyMap<string, number>): Block {
  /** A literal that is used once stands where it is used. */
  const once = new Map<string, TextExpr>();
  const map: Mapper = (expr) => {
    if (expr.kind === "ref" && known.has(lookedAt(expr) ?? "")) {
      const str = once.get(lookedAt(expr) ?? "") ?? expr.expr;
      return expr.gives === "value" ? givenText(str) : str;
    }
    if (expr.kind === "assign" && known.has(variableOf(expr.place) ?? "")) return assign(expr.place, asLent(expr.value, map) ?? expr.value);
    if (expr.kind !== "block") return mapParts(expr, map);
    const stmts = expr.stmts.flatMap((stmt): readonly Stmt[] => {
      if (stmt.kind !== "let" || stmt.pat.kind !== "ident" || !known.has(stmt.pat.name)) return [mapStmt(stmt, map)];
      const { name } = stmt.pat;
      const init = stmt.init && (asLent(stmt.init, map) ?? stmt.init);
      if (init?.kind === "text" && !facts.mutable.has(name) && uses.get(name) === 1) {
        once.set(name, init);
        return [];
      }
      return [{ ...stmt, ty: lentType(null), init }];
    });
    return { ...expr, stmts, tail: expr.tail && map(expr.tail) };
  };
  const mapped = map(body);
  return mapped.kind === "block" ? mapped : body;
}

/** A value made of known texts, as a value of the type `Str`. `inside` maps what stands before the texts. */
function asLent(expr: Expr, inside: Mapper = (each) => each): Expr | null {
  const text = ownedLiteral(expr);
  if (text !== null) return literal(text, "lent");
  switch (expr.kind) {
    case "if": {
      const then = asLent(expr.then, inside);
      const orElse = expr.orElse && asLent(expr.orElse, inside);
      if (then?.kind !== "block" || (orElse?.kind !== "block" && orElse?.kind !== "if")) return null;
      const { cond } = expr;
      return { ...expr, cond: cond.kind === "letCond" ? { ...cond, expr: inside(cond.expr) } : inside(cond), then, orElse };
    }
    case "match": {
      const arms = [];
      for (const arm of expr.arms) {
        const body = asLent(arm.body, inside);
        if (body === null) return null;
        arms.push({ ...arm, guard: arm.guard && inside(arm.guard), body });
      }
      return { ...expr, scrutinee: inside(expr.scrutinee), arms };
    }
    case "block": {
      if (expr.label !== null) return null;
      const last = expr.stmts.at(-1);
      const tail = expr.tail === null ? null : asLent(expr.tail, inside);
      if (tail === null && (expr.tail !== null || last?.kind !== "expr" || !leaves(last.expr))) return null;
      return { ...expr, stmts: expr.stmts.map((stmt) => mapStmt(stmt, inside)), tail };
    }
    // Every other expression is a value, or leaves before there is one.
    default:
      return leaves(expr) ? inside(expr) : null;
  }
}
