/**
 * The form of a function body. The emitter writes one statement of Rust for each of MIR,
 * which is three-address code: every operand has a name, a branch assigns the variable its
 * value goes to, and a loop leaves through a `break`. This pass writes the same program the
 * way Rust has it: nested expressions, the value of an `if` or a `match`, `while`, and no
 * variable that only gives a value a second name.
 *
 * It changes no operation and no order that can be observed. What may move over what is
 * decided in shape-effects.ts.
 */

import type { AssignOp, BinaryOp, Block, Cond, Expr, IfExpr, Stmt } from "./ast.ts";
import { assign, block, ifElse, letCond, whileLoop } from "./build.ts";
import { isBlockLike } from "./precedence.ts";
import { forEachExpr, mapParts, type Mapper, mapStmt, variableOf } from "./rust-walk.ts";
import { type BodyFacts, commute, type Effects, Evaluation, recordOrigins } from "./shape-effects.ts";
import { Folding, type Line } from "./shape-fold.ts";
import { withoutUnusedMut, withoutUnusedParts } from "./shape-pattern.ts";
import { polished } from "./shape-polish.ts";
import { mentions, Renaming } from "./shape-rename.ts";
import { Values } from "./shape-value.ts";

/** Afterwards `facts.mutable` has the variables that are written in the result. */
export function shapeBody(body: Block, facts: BodyFacts, returnsRef: boolean): Block {
  const uses = new Map<string, number>();
  forEachExpr(body, (expr) => {
    const name = variableOf(expr);
    if (name !== null) uses.set(name, (uses.get(name) ?? 0) + 1);
  });
  const used = withoutUnusedParts(body, uses);
  recordOrigins(used, facts);
  const shaped = polished(new Shape(facts, uses, returnsRef).block(used, true, true));
  return withoutUnusedMut(shaped.kind === "block" ? shaped : block([], shaped), facts);
}

class Shape {
  private readonly folding: Folding;
  private readonly renaming: Renaming;
  private readonly values: Values;

  constructor(
    private readonly facts: BodyFacts,
    /** How often the body names each variable. */
    private readonly uses: Map<string, number>,
    returnsRef: boolean,
  ) {
    this.folding = new Folding(facts, uses, returnsRef);
    this.renaming = new Renaming(facts, uses);
    this.values = new Values(facts);
  }

  /** The blocks inside come first: their values become parts of the statements of this one. */
  block(body: Block, typed = true, isBody = false): Block {
    const lines: Line[] = body.stmts.map((stmt) => ({ kind: "stmt", stmt: this.tested(mapStmt(stmt, this.inner)) }));
    if (body.tail !== null) lines.push({ kind: "tail", expr: this.inner(body.tail) });
    this.initialise(lines);
    this.folding.fold(lines, typed);
    if (this.renaming.merge(lines, isBody)) this.folding.fold(lines, typed);
    const stmts: Stmt[] = [];
    let tail: Expr | null = null;
    for (const line of lines) {
      if (line.kind === "tail") tail = this.finished(line.expr);
      else stmts.push(mapStmt(line.stmt, this.finished));
    }
    return { ...body, stmts, tail };
  }

  /** A `let … else` that binds nothing is a test. */
  private tested(stmt: Stmt): Stmt {
    if (stmt.kind !== "letElse") return stmt;
    const test = this.values.test(letCond(stmt.pat, stmt.init));
    return test === null ? stmt : { kind: "expr", expr: ifElse(this.values.negated(test), stmt.orElse), semi: false };
  }

  private readonly inner: Mapper = (expr) => {
    if (expr.kind === "block") return this.block(expr);
    if (expr.kind !== "closure") return mapParts(expr, this.inner);
    // The type of a comparison is that of its value.
    const body = expr.body.kind === "block" ? this.block(expr.body, false) : this.inner(expr.body);
    return { ...expr, body: body.kind === "block" && body.stmts.length === 0 && body.tail !== null ? body.tail : body };
  };

  /** Gives a variable its value where it is declared. */
  private initialise(lines: Line[]): void {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line?.kind !== "stmt" || line.stmt.kind !== "let" || line.stmt.init !== null || line.stmt.pat.kind !== "ident") continue;
      const { name } = line.stmt.pat;
      const at = lines.findIndex((other, j) => j > i && mentions(other, name));
      const first = lines[at];
      if (first?.kind !== "stmt" || first.stmt.kind !== "expr") continue;
      const value = this.values.assigned(first.stmt.expr, name);
      if (value === null) continue;
      const { taken } = this.values;
      const given: Line = { kind: "stmt", stmt: { ...line.stmt, init: value } };
      // The value must not name the variable: a branch assigned it and went on.
      if (mentions({ kind: "tail", expr: value }, name)) continue;
      this.uses.set(name, (this.uses.get(name) ?? 0) - taken);
      lines[at] = given;
      lines.splice(i, 1);
      i--;
    }
  }

  // ---------------------------------------------------------------- statements in their last form

  private readonly finished: Mapper = (expr) => {
    switch (expr.kind) {
      case "if":
        return this.branches(expr);
      case "loop":
        return this.loop(expr);
      case "assign":
        return this.compound(expr);
      default:
        return expr;
    }
  };

  /** A branch without statements is left out, and a condition is not negated where the branches can change places. */
  private branches(expr: IfExpr): IfExpr {
    const { then } = expr;
    const cond = this.condition(expr.cond, isEmpty(then));
    const last = expr.orElse === null ? null : chained(expr.orElse);
    const orElse = last === null || isEmpty(last) ? null : last.kind === "if" ? this.branches(last) : last;
    if (cond.kind === "letCond" || orElse === null) return { ...expr, cond, orElse };
    if (isEmpty(then)) return { ...expr, cond: this.values.negated(cond), then: orElse.kind === "if" ? block([{ kind: "expr", expr: orElse, semi: false }]) : orElse, orElse: null };
    if (cond.kind === "unary" && cond.op === "!" && orElse.kind === "block") return { ...expr, cond: cond.expr, then: orElse, orElse: then };
    return { ...expr, cond, orElse };
  }

  /** `if let Some(_) = value` asks `value.is_some()`. Another pattern without a name stays one where it reads as well. */
  private condition(cond: Cond, isNegated: boolean): Cond {
    if (cond.kind !== "letCond") return cond.kind === "unary" && cond.op === "!" ? this.values.negated(cond.expr) : cond;
    const test = this.values.test(cond);
    return test !== null && (isNegated || test.kind === "methodCall") ? test : cond;
  }

  /** A loop that begins with the test that ends it. */
  private loop(expr: Extract<Expr, { readonly kind: "loop" }>): Expr {
    const { label, body } = expr;
    const [first, ...rest] = body.stmts;
    const test = first?.kind === "expr" ? first.expr : body.stmts.length === 0 ? body.tail : null;
    if (test?.kind !== "if") return expr;
    const isExit = (branch: Block | Expr | null): boolean => {
      if (branch?.kind !== "block" || branch.tail !== null || branch.stmts.length !== 1) return false;
      const [only] = branch.stmts;
      return only?.kind === "expr" && only.expr.kind === "break" && (only.expr.label === null || only.expr.label === label);
    };
    const { cond, then, orElse } = test;
    const repeat = (held: Cond, inside: Block) => whileLoop(held, inside, label);
    if (isExit(then) && orElse === null && cond.kind !== "letCond") return repeat(this.values.negated(cond), { ...body, stmts: rest });
    if (isExit(orElse) && rest.length === 0) return repeat(cond, then);
    return expr;
  }

  /**
   * `place op= value` of two numbers evaluates the value before it reads the place, and
   * `place = place op value` after: the two are one where the value does not write the place.
   */
  private compound(expr: Extract<Expr, { readonly kind: "assign" }>): Expr {
    const { place, value, op } = expr;
    if (op !== "=" || value.kind !== "binary" || !samePlace(place, value.left) || isBlockLike(value.right)) return expr;
    const both = COMPOUND[value.op];
    return both === undefined || !commute(this.effectsOf(value.left), this.effectsOf(value.right)) ? expr : assign(place, value.right, both);
  }

  private effectsOf(expr: Expr): Effects {
    const evaluation = new Evaluation(this.facts);
    evaluation.tail(expr);
    return evaluation.effects();
  }
}

/** `else if` in the place of a block that holds an `if` alone. */
function chained(orElse: Block | IfExpr): Block | IfExpr {
  if (orElse.kind === "if" || orElse.label !== null) return orElse;
  const [only] = orElse.stmts;
  const inner = orElse.stmts.length === 0 ? orElse.tail : orElse.stmts.length === 1 && orElse.tail === null && only?.kind === "expr" ? only.expr : null;
  return inner?.kind === "if" ? inner : orElse;
}

function isEmpty(branch: Block | Expr): boolean {
  return branch.kind === "block" && branch.stmts.length === 0 && branch.tail === null;
}

// ---------------------------------------------------------------- compound assignment

const COMPOUND: Partial<Record<BinaryOp, AssignOp>> = { "+": "+=", "-": "-=", "*": "*=", "/": "/=", "%": "%=", "&": "&=", "|": "|=", "^": "^=" };

/** One place, written without an evaluation that could differ between two times. */
function samePlace(a: Expr, b: Expr): boolean {
  switch (a.kind) {
    case "path":
      return b.kind === "path" && variableOf(a) !== null && variableOf(a) === variableOf(b);
    case "field":
      return b.kind === "field" && a.name === b.name && samePlace(a.object, b.object);
    case "tupleField":
      return b.kind === "tupleField" && a.index === b.index && samePlace(a.object, b.object);
    case "index":
      return b.kind === "index" && samePlace(a.object, b.object) && samePlace(a.index, b.index);
    case "unary":
      return a.op === "*" && b.kind === "unary" && b.op === "*" && samePlace(a.expr, b.expr);
    case "cast":
      return b.kind === "cast" && a.ty === b.ty && samePlace(a.expr, b.expr);
    case "lit":
      return b.kind === "lit" && a.lit.kind === "int" && b.lit.kind === "int" && a.lit.value === b.lit.value;
    default:
      return false;
  }
}
