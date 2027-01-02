// Temporaries. MIR names every intermediate value; Rust nests expressions. A `let` whose
// variable is used once, in a statement right behind it, is written where it is used.

import type { Expr, Stmt, Type } from "./ast.ts";
import { isBlockLike } from "./precedence.ts";
import { mapParts, type Mapper, mapStmt, variableOf } from "./rust-walk.ts";
import { type BodyFacts, commute, type Effects, Evaluation, independent, type Position } from "./shape-effects.ts";

/** How many statements a temporary may pass on the way to its use. */
const REACH = 8;
/** The most parts an expression may have that takes the place of a variable the source names. */
const SHORT = 10;

/** A statement, or the value at the end of a block. */
export type Line = { readonly kind: "stmt"; readonly stmt: Stmt } | { readonly kind: "tail"; readonly expr: Expr };

export class Folding {
  private typedTail = true;

  constructor(
    private readonly facts: BodyFacts,
    /** How often the body names each variable. */
    private readonly uses: ReadonlyMap<string, number>,
    /** The function returns a reference. */
    private readonly returnsRef: boolean,
  ) {}

  /**
   * From the last line to the first, so that an expression is complete before it moves.
   * `typed`: what stands around the block gives its value the type.
   */
  fold(lines: Line[], typed: boolean): void {
    this.typedTail = typed;
    for (let i = lines.length - 2; i >= 0; i--) {
      const line = lines[i];
      if (line?.kind === "stmt" && this.foldOne(lines, i, line.stmt)) lines.splice(i, 1);
    }
  }

  private foldOne(lines: Line[], from: number, stmt: Stmt): boolean {
    if (stmt.kind !== "let" || stmt.init === null || stmt.pat.kind !== "ident" || stmt.pat.mutable || stmt.pat.byRef) return false;
    const { init, ty, pat } = stmt;
    if (this.uses.get(pat.name) !== 1) return false;
    const own = this.evaluate({ kind: "stmt", stmt }, null).effects();
    for (let at = from + 1; at < lines.length && at <= from + REACH; at++) {
      const line = lines[at];
      if (line === undefined) return false;
      const evaluation = this.evaluate(line, pat.name);
      const { position } = evaluation;
      if (position !== null) {
        // A name of the source stays with a long expression, except that of a value the block ends with.
        const isNamed = !this.facts.temporaries.has(pat.name) && !(position.whole && line.kind === "tail");
        if (isNamed && !isShort(init)) return false;
        const value = position.typed || !needsType(init) ? init : withSuffix(init, ty);
        if (value === null || !this.fits(init, ty, own, line, position, evaluation.effects())) return false;
        lines[at] = this.replace(line, pat.name, value);
        return true;
      }
      // The use is inside a block, or the temporary cannot pass the line.
      if (!isPlain(line) || !passes(own, evaluation.effects()) || declares(line, init)) return false;
    }
    return false;
  }

  private evaluate(line: Line, target: string | null): Evaluation {
    const evaluation = new Evaluation(this.facts, target);
    if (line.kind === "tail") evaluation.tail(line.expr, this.typedTail);
    else evaluation.head(line.stmt);
    return evaluation;
  }

  private fits(init: Expr, ty: Type | null, own: Effects, line: Line, { before, use, projected, whole }: Position, effects: Effects): boolean {
    if (isBlockLike(init) && !whole) return false;
    if (!isEmpty(before) && !commute(own, before)) return false;
    const isReference = ty?.kind === "ref";
    if (isPlace(init) && !isReference) return use === "copy" || (use !== "exclusive" && this.keepsPlace(own, effects) && !this.keepsReference(line));
    if (use === "copy" && !projected) return true;
    if (use === "exclusive" && !isReference) return false;
    // A value that is lent lives to the end of the statement, and a reference the statement keeps would outlive it.
    return isReference || !this.keepsReference(line);
  }

  /**
   * Nothing in the statement, its blocks included, changes the place that is now looked at
   * and was copied before. Where an exclusive reference leads to it, the reference is now
   * used until the end of the statement, and nothing else may look at what it names.
   */
  private keepsPlace(own: Effects, effects: Effects): boolean {
    const all = new Evaluation(this.facts);
    for (const part of effects.nested) all.inside(part);
    return [...effects.accesses, ...all.effects().accesses].every((access) => own.accesses.every((looked) => independent(looked.via !== undefined && looked.use === "exclusive" ? looked : { ...looked, use: "shared" }, access)));
  }

  private keepsReference(line: Line): boolean {
    if (line.kind === "tail") return this.returnsRef;
    const { stmt } = line;
    if (stmt.kind === "let") return stmt.pat.kind !== "ident" || stmt.ty?.kind === "ref";
    if (stmt.kind === "letElse") return true;
    if (stmt.kind !== "expr") return false;
    const { expr } = stmt;
    if (expr.kind === "return" || expr.kind === "break") return this.returnsRef;
    return expr.kind === "assign" && this.facts.shared.has(variableOf(expr.place) ?? "");
  }

  private replace(line: Line, name: string, value: Expr): Line {
    const map: Mapper = (expr) => {
      if (variableOf(expr) === name) return value;
      const next = mapParts(expr, map);
      return next === expr ? expr : this.carry(expr, withoutDetour(next));
    };
    return line.kind === "tail" ? { kind: "tail", expr: map(line.expr) } : { kind: "stmt", stmt: mapStmt(line.stmt, map) };
  }

  /** What is known of an expression holds for the one that replaces it. */
  private carry(from: Expr, to: Expr): Expr {
    for (const facts of [this.facts.moves, this.facts.ordered, this.facts.plain]) if (facts.has(from)) facts.add(to);
    return to;
  }
}

/** Without a reference that is taken and followed at once. */
function withoutDetour(expr: Expr): Expr {
  switch (expr.kind) {
    case "unary":
      return expr.op === "*" && expr.expr.kind === "ref" ? expr.expr.expr : expr;
    case "field":
    case "tupleField":
    case "index":
      return expr.object.kind === "ref" ? { ...expr, object: expr.object.expr } : expr;
    case "methodCall":
      return expr.receiver.kind === "ref" ? { ...expr, receiver: expr.receiver.expr } : expr;
    case "ref":
      return !expr.mutable && expr.expr.kind === "unary" && expr.expr.op === "*" && expr.expr.expr.kind === "ref" ? expr.expr.expr : expr;
    default:
      return expr;
  }
}

/** A statement whose parts all run, once. */
function isPlain(line: Line): boolean {
  return line.kind === "stmt" && (line.stmt.kind === "let" || (line.stmt.kind === "expr" && !isBlockLike(line.stmt.expr)));
}

function passes(own: Effects, other: Effects): boolean {
  return isEmpty(other) || commute(own, other);
}

/** The line declares a variable whose name the expression uses for another one. */
function declares(line: Line, init: Expr): boolean {
  if (line.kind !== "stmt" || line.stmt.kind !== "let" || line.stmt.pat.kind !== "ident") return line.kind !== "stmt" || line.stmt.kind === "letElse";
  return mentions(init, line.stmt.pat.name) > 0;
}

/** How often an expression names a variable. */
function mentions(expr: Expr, name: string): number {
  let count = 0;
  const visit: Mapper = (each) => {
    if (variableOf(each) === name) count++;
    mapParts(each, visit);
    return each;
  };
  visit(expr);
  return count;
}

const isEmpty = ({ accesses, calls, stops, stores, jumps, nested }: Effects): boolean => accesses.length === 0 && !calls && !stops && !stores && !jumps && nested.length === 0;

/** A place, which a position can look at where the temporary held a copy. */
export function isPlace(expr: Expr): boolean {
  switch (expr.kind) {
    case "path":
      return true;
    case "field":
    case "tupleField":
    case "index":
      return isPlace(expr.object);
    case "unary":
      return expr.op === "*";
    default:
      return false;
  }
}

/** An expression that has its type from the declaration of the variable. */
function needsType(expr: Expr): boolean {
  switch (expr.kind) {
    case "lit":
      return (expr.lit.kind === "int" || expr.lit.kind === "float") && expr.lit.suffix === null;
    case "path":
      return variableOf(expr) === "None";
    case "unary":
    case "ref":
      return needsType(expr.expr);
    case "binary":
      return needsType(expr.left) && needsType(expr.right);
    case "tuple":
    case "array":
      return expr.elems.length === 0 || expr.elems.some(needsType);
    case "macro":
      return expr.body.kind === "args" && expr.body.args.some((arg) => arg.kind === "expr" && needsType(arg.expr));
    case "call": {
      if (expr.callee.kind !== "path") return false;
      const { segments } = expr.callee.path;
      // `Some(…)` has the type of its value. A function without a value among its operands can be generic in its result.
      if (segments.length === 1) return variableOf(expr.callee) === "Some" && expr.args.some(needsType);
      return expr.args.length === 0 || GENERIC.has(segments.at(-1)?.name ?? "") || (segments[0]?.name === "microts" && expr.args.every(needsType));
    }
    case "block":
      return expr.tail === null || needsType(expr.tail);
    case "if":
      return needsType(expr.then) || (expr.orElse !== null && needsType(expr.orElse));
    case "match":
      return expr.arms.some((arm) => needsType(arm.body));
    default:
      return false;
  }
}

/** A number, or an array of numbers, that says its type itself: one number with a suffix decides it. */
function withSuffix(expr: Expr, ty: Type | null): Expr | null {
  if (ty?.kind !== "path") return null;
  const [only] = ty.path.segments;
  if (only === undefined || ty.path.segments.length !== 1) return null;
  if (expr.kind === "unary" && expr.op === "-") {
    const inner = withSuffix(expr.expr, ty);
    return inner && { ...expr, expr: inner };
  }
  if (expr.kind === "lit") {
    const suffix = NUMBER_TYPES.find((name) => name === only.name);
    if (suffix === undefined) return null;
    if (expr.lit.kind === "float") return suffix === "f32" || suffix === "f64" ? { ...expr, lit: { ...expr.lit, suffix } } : null;
    return expr.lit.kind === "int" && suffix !== "f32" && suffix !== "f64" ? { ...expr, lit: { ...expr.lit, suffix } } : null;
  }
  const elem = only.args?.kind === "angle" ? only.args.args[0] : undefined;
  if (expr.kind !== "macro" || expr.body.kind !== "args" || only.name !== "Vec" || elem?.kind !== "type") return null;
  const [first, ...rest] = expr.body.args;
  const given = first?.kind === "expr" ? withSuffix(first.expr, elem.ty) : null;
  return given && { ...expr, body: { ...expr.body, args: [{ kind: "expr", expr: given }, ...rest] } };
}

const NUMBER_TYPES = ["i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64", "usize", "f32", "f64"] as const;

/** Functions whose result type is more than the types of their operands. */
const GENERIC: ReadonlySet<string> = new Set(["with_capacity", "cap_from", "filled"]);

/** The expression has few parts: it says no less than the name of a variable. */
function isShort(expr: Expr): boolean {
  let parts = 0;
  const visit: Mapper = (each) => {
    if (parts++ < SHORT) mapParts(each, visit);
    return each;
  };
  visit(expr);
  return parts <= SHORT;
}
