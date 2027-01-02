// Values of statements. MIR declares a local, runs an `if` or a `match` whose branches
// assign it, and reads it behind; in Rust the `if` is the value of the declaration.

import type { BinaryOp, Block, Cond, Expr, IfExpr, Stmt } from "./ast.ts";
import { binary, block, breakLoop, lit, matches, not } from "./build.ts";
import { isBlockLike } from "./precedence.ts";
import { method, type RustMethod } from "./rust-methods.ts";
import { isPath, mapBlock, mapParts, type Mapper, variableOf } from "./rust-walk.ts";
import type { BodyFacts } from "./shape-effects.ts";
import { ownedLiteral } from "./text-forms.ts";

export class Values {
  /** How many assignments the value that was last built took the place of. */
  taken = 0;

  constructor(private readonly facts: BodyFacts) {}

  /**
   * The value an expression statement gives a variable, when every path through it either
   * ends with an assignment to the variable or leaves the function or a loop. Null when it
   * is none of that form.
   */
  assigned(expr: Expr, name: string): Expr | null {
    this.taken = 0;
    const value = this.valueOf(expr, name);
    return this.taken > 0 ? value : null;
  }

  private valueOf(expr: Expr, name: string): Expr | null {
    switch (expr.kind) {
      case "assign":
        if (expr.op !== "=" || variableOf(expr.place) !== name) return null;
        this.taken++;
        return expr.value;
      case "block":
        return this.blockValue(expr, name);
      case "if": {
        if (expr.orElse === null) return null;
        const then = this.blockValue(expr.then, name);
        const orElse = then && this.valueOf(expr.orElse, name);
        if (then === null || orElse === null) return null;
        return this.simplified({ ...expr, then, orElse: orElse.kind === "if" || orElse.kind === "block" ? orElse : block([], orElse) });
      }
      case "match": {
        const arms = [];
        for (const arm of expr.arms) {
          const body = this.valueOf(arm.body, name);
          if (body === null) return null;
          arms.push({ ...arm, body: body.kind === "block" && body.stmts.length === 0 && body.tail !== null ? body.tail : body });
        }
        return { ...expr, arms };
      }
      // Every other expression gives no value to the variable, and is no branch unless it leaves.
      default:
        return leaves(expr) ? expr : null;
    }
  }

  private blockValue(body: Block, name: string): Block | null {
    const { label, stmts, tail } = body;
    if (tail !== null) {
      const value = this.valueOf(tail, name);
      return value && this.labelled(body, stmts, value, name);
    }
    const last = stmts.at(-1);
    if (last?.kind !== "expr") return null;
    if (label !== null && last.expr.kind === "break" && last.expr.label === label) return this.labelled(body, stmts, null, name);
    if (leaves(last.expr)) return label === null ? body : this.labelled(body, stmts, null, name);
    const value = this.valueOf(last.expr, name);
    return value && this.labelled(body, stmts.slice(0, -1), value, name);
  }

  /** In a labelled block a jump to the end stands behind an assignment, and takes the value along. */
  private labelled(body: Block, stmts: readonly Stmt[], tail: Expr | null, name: string): Block | null {
    if (body.label === null) return { ...body, stmts, tail };
    const { label } = body;
    let isWhole = true;
    const inBlock = (inner: Block): Block => {
      const last = inner.stmts.at(-1);
      const given = inner.stmts.at(-2);
      const jumps = inner.tail === null && last?.kind === "expr" && last.expr.kind === "break" && last.expr.label === label;
      if (!jumps) return mapBlock(inner, map);
      const value = given?.kind === "expr" ? this.valueOf(given.expr, name) : null;
      if (value === null) {
        isWhole = false;
        return inner;
      }
      return mapBlock({ ...inner, stmts: [...inner.stmts.slice(0, -2), { kind: "expr", expr: breakLoop(label, value), semi: true }] }, map);
    };
    const map: Mapper = (expr) => {
      if (expr.kind === "block") return inBlock(expr);
      if (expr.kind === "break" && expr.label === label && expr.value === null) isWhole = false;
      return mapParts(expr, map);
    };
    const inner = inBlock({ ...body, stmts, tail });
    return isWhole ? inner : null;
  }

  // ---------------------------------------------------------------- conditions

  /** An `if` whose branches are truth values is an expression without branches. */
  simplified(expr: IfExpr): Expr {
    const whole = present(expr);
    if (whole !== null && expr.cond.kind === "letCond") {
      // The pattern takes its part out of the value, and the whole value goes instead.
      const taken = expr.cond.expr;
      this.facts.moves.add(taken.kind === "unary" ? taken.expr : taken);
      return whole;
    }
    const { cond, then, orElse } = expr;
    const first = onlyValue(then);
    const second = orElse === null ? null : orElse.kind === "if" ? orElse : onlyValue(orElse);
    if (first === null || second === null) return expr;
    const truth = truthOf(first);
    const otherwise = truthOf(second);
    if (truth === null && otherwise === null) return expr;
    const test = testOf(cond);
    if (test === null) return expr;
    if (truth !== null && otherwise !== null) return truth === otherwise ? expr : truth ? test : this.negated(test);
    if (truth !== null) return isBlockLike(second) ? expr : truth ? binary(test, "||", second) : binary(this.negated(test), "&&", second);
    if (isBlockLike(first)) return expr;
    return otherwise === true ? binary(this.negated(test), "||", first) : binary(test, "&&", first);
  }

  negated(expr: Expr): Expr {
    switch (expr.kind) {
      case "unary":
        return expr.op === "!" ? expr.expr : not(expr);
      case "lit":
        return expr.lit.kind === "bool" ? lit.bool(!expr.lit.value) : not(expr);
      case "methodCall":
        return expr.name === "is_some" ? { ...expr, name: "is_none" } : expr.name === "is_none" ? { ...expr, name: "is_some" } : not(expr);
      case "binary": {
        const op = OPPOSITE[expr.op];
        if (op === undefined) return not(expr);
        const isOrdered = this.facts.ordered.has(expr);
        if (!isOrdered && op !== "==" && op !== "!=") return not(expr);
        const result: Expr = { ...expr, op };
        if (isOrdered) this.facts.ordered.add(result);
        return result;
      }
      // Every other condition has no opposite of its own.
      default:
        return not(expr);
    }
  }
}

/** A condition as a value. Null for a pattern that binds a part. */
export function testOf(cond: Cond): Expr | null {
  if (cond.kind !== "letCond") return cond;
  const { pat, expr } = cond;
  const option = (name: RustMethod) => method(expr.kind === "ref" || (expr.kind === "unary" && expr.op === "*") ? expr.expr : expr, name);
  if (pat.kind === "path" && pat.path.segments.length === 1) return option("is_none");
  if (pat.kind === "tupleStruct" && pat.elems.every((elem) => elem.kind === "wildcard")) {
    return pat.path.segments.length === 1 ? option("is_some") : matches(expr, pat);
  }
  return pat.kind === "path" || (pat.kind === "struct" && pat.fields.length === 0) ? matches(expr, pat) : null;
}

const OPPOSITE: Partial<Record<BinaryOp, BinaryOp>> = { "==": "!=", "!=": "==", "<": ">=", ">=": "<", ">": "<=", "<=": ">" };

/** The value of a block without statements. */
export function onlyValue(body: Block): Expr | null {
  return body.stmts.length === 0 && body.label === null ? body.tail : null;
}

function truthOf(expr: Expr): boolean | null {
  return expr.kind === "lit" && expr.lit.kind === "bool" ? expr.lit.value : null;
}

/** `if let Some(x) = value { x } else { other }`, and the same with `Some(x)` and `None`. */
export function present({ cond, then, orElse }: IfExpr): Expr | null {
  if (cond.kind !== "letCond" || cond.expr.kind === "ref" || cond.pat.kind !== "tupleStruct" || orElse?.kind !== "block") return null;
  const [part, ...more] = cond.pat.elems;
  const given = onlyValue(then);
  const other = onlyValue(orElse);
  if (part?.kind !== "ident" || part.byRef || part.mutable || more.length > 0 || cond.pat.path.segments.length !== 1 || given === null || other === null) return null;
  const isSame = given.kind === "call" && variableOf(given.callee) === "Some" && given.args.length === 1 && variableOf(given.args[0] ?? given) === part.name;
  if (isSame && variableOf(other) === "None") return cond.expr;
  if (variableOf(given) !== part.name) return null;
  const value = cond.expr.kind === "unary" && cond.expr.op === "*" ? cond.expr.expr : cond.expr;
  if (variableOf(other) === "None") return method(value, "flatten");
  if (ownedLiteral(other) === "" || (other.kind === "call" && isPath(other.callee, "Vec", "new"))) return method(value, "unwrap_or_default");
  return isNumber(other) ? method(value, "unwrap_or", other) : null;
}

const isNumber = (expr: Expr): boolean => expr.kind === "lit" || (expr.kind === "unary" && expr.op === "-" && expr.expr.kind === "lit");

/** Control does not reach what follows the expression. */
export function leaves(expr: Expr): boolean {
  if (expr.kind === "return" || expr.kind === "break" || expr.kind === "continue") return true;
  if (expr.kind !== "call" || expr.callee.kind !== "path") return false;
  const { segments } = expr.callee.path;
  return segments.length === 3 && segments[0]?.name === "microts" && segments[1]?.name === "trap";
}
