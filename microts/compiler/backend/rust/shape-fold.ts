// Temporaries. MIR names every intermediate value; Rust nests expressions. A `let` whose
// variable is used once, in a statement right behind it, is written where it is used.

import type { Expr, Stmt, Type } from "./ast.ts";
import { isBlockLike } from "./precedence.ts";
import { RUNTIME } from "./runtime-abi.ts";
import { isCallOf, mapParts, type Mapper, variableOf } from "./rust-walk.ts";
import { type BodyFacts, type Effects, Evaluation, type Hole } from "./shape-effects.ts";
import { isPlace } from "./shape-place.ts";
import { isLentType, ownedLiteral } from "./text-forms.ts";
import { type Line, Trace } from "./shape-trace.ts";

/** How many statements a temporary may pass on the way to its use. */
const REACH = 8;
/** The most parts an expression may have that takes the place of a variable the source names. */
const SHORT = 10;

export class Folding {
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
    /** What stays, from the last line to the first. */
    const kept: Trace[] = [];
    for (let line = lines.pop(); line !== undefined; line = lines.pop()) {
      if (line.kind !== "stmt" || !this.foldOne(kept, line.stmt)) kept.push(new Trace(line, typed, this.facts, this.uses));
    }
    for (let trace = kept.pop(); trace !== undefined; trace = kept.pop()) lines.push(trace.written());
  }

  private foldOne(kept: readonly Trace[], stmt: Stmt): boolean {
    if (stmt.kind !== "let" || stmt.init === null || stmt.pat.kind !== "ident" || stmt.pat.mutable || stmt.pat.byRef) return false;
    const { init, ty, pat } = stmt;
    if (this.uses.get(pat.name) !== 1) return false;
    const evaluation = new Evaluation(this.facts);
    evaluation.head(stmt);
    const own = evaluation.effects();
    for (const trace of kept.slice(-REACH).reverse()) {
      const hole = trace.hole(pat.name);
      if (hole !== null) {
        const isWhole = hole.at.whole && !hole.projected;
        // A name of the source stays with a long expression, except that of a value the block ends with.
        const isNamed = !this.facts.temporaries.has(pat.name) && !(isWhole && trace.line.kind === "tail");
        if (isNamed && !isShort(init)) return false;
        const value = (hole.at.typed && !hole.projected) || !needsType(init) ? init : withSuffix(init, ty);
        if (value === null || !this.fits(init, ty, own, trace, hole, isWhole)) return false;
        trace.fill(pat.name, value);
        return true;
      }
      // The use is inside a block, or the temporary cannot pass the line.
      if (!isPlain(trace) || !trace.passes(own, null) || declares(trace.line, init)) return false;
    }
    return false;
  }

  private fits(init: Expr, ty: Type | null, own: Effects, trace: Trace, hole: Hole, isWhole: boolean): boolean {
    if (isBlockLike(init) && !isWhole) return false;
    if (!trace.passes(own, hole)) return false;
    const { use, projected } = hole;
    const isReference = ty !== null && holdsReference(ty);
    if (isPlace(init) && !isReference) return use === "copy" || (use !== "exclusive" && this.keepsPlace(own, trace) && !this.keepsReference(trace));
    if (use === "copy" && !projected) return true;
    if (use === "exclusive" && !isReference) return false;
    // A value that is lent lives to the end of the statement, and a reference the statement keeps would outlive it.
    return isReference || !this.keepsReference(trace);
  }

  /**
   * Nothing in the statement, its blocks included, changes the place that is now looked at
   * and was copied before. Where an exclusive reference leads to it, the reference is now
   * used until the end of the statement, and nothing else may look at what it names.
   */
  private keepsPlace(own: Effects, trace: Trace): boolean {
    return trace.allows(own.accesses.map((looked) => (looked.via !== undefined && looked.use === "exclusive" ? looked : { ...looked, use: "shared" })));
  }

  private keepsReference(trace: Trace): boolean {
    const { line } = trace;
    if (line.kind === "tail") return this.returnsRef;
    const { stmt } = line;
    if (stmt.kind === "let") return stmt.pat.kind !== "ident" || (stmt.ty !== null && holdsReference(stmt.ty));
    if (stmt.kind === "letElse") return true;
    if (stmt.kind !== "expr") return false;
    const expr = trace.seen(stmt.expr);
    if (expr.kind === "return" || expr.kind === "break") return this.returnsRef;
    return expr.kind === "assign" && this.facts.shared.has(variableOf(trace.seen(expr.place)) ?? "");
  }
}

/** The variable of this type holds a reference, which a text that is lent is as well. */
function holdsReference(ty: Type): boolean {
  return ty.kind === "ref" || isLentType(ty);
}

/** A statement whose parts all run, once. */
function isPlain(trace: Trace): boolean {
  const { line } = trace;
  return line.kind === "stmt" && (line.stmt.kind === "let" || (line.stmt.kind === "expr" && !isBlockLike(trace.seen(line.stmt.expr))));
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

/** An expression that has its type from the declaration of the variable. */
export function needsType(expr: Expr): boolean {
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
      // A link has the type of the lists of its group as well, which its value does not name.
      if (isCallOf(expr, RUNTIME.newLink) || isCallOf(expr, RUNTIME.newNest)) return true;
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
    // Every other expression has the type of what it names, calls or builds.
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
    // A text that is made where it stands is a call and its operand.
    if (ownedLiteral(each) !== null) parts += 2;
    // The variable holds the reference that is lent.
    if (each.kind === "ref" && each.gives !== "value" && each.expr.kind === "unary" && each.expr.op === "*" && variableOf(each.expr.expr) !== null) return visit(each.expr.expr);
    if (parts++ < SHORT) mapParts(each, visit);
    return each;
  };
  visit(expr);
  return parts <= SHORT;
}
