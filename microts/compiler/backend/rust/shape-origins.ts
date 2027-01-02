// What the variables that hold a reference point into.

import type { Block, Expr, Stmt } from "./ast.ts";
import { mapBlock, mapParts, type Mapper, variableOf } from "./rust-walk.ts";
import { boundNames } from "./shape-binds.ts";
import { type Access, type BodyFacts, Evaluation } from "./shape-effects.ts";

/**
 * Records what each local that holds a reference points into: the places its value is made
 * from, as long as it is used. For the result of a call these are all places the call is
 * lent.
 */
export function recordOrigins(body: Block, facts: BodyFacts): void {
  const record = (names: readonly string[], expr: Expr) => {
    const held = names.filter((name) => facts.shared.has(name) || facts.exclusive.has(name));
    if (held.length === 0) return;
    const evaluation = new Evaluation(facts);
    evaluation.inside(expr);
    const { accesses } = evaluation.effects();
    for (const name of held) {
      const use = facts.exclusive.has(name) ? "exclusive" : "shared";
      facts.origins.set(name, [...(facts.origins.get(name) ?? []), ...accesses.map(({ path }): Access => ({ path, use }))]);
    }
  };
  const inExpr: Mapper = (expr) => {
    if (expr.kind === "block") return mapBlock({ ...expr, stmts: expr.stmts.map(inStmt) }, inExpr);
    if ((expr.kind === "if" || expr.kind === "while") && expr.cond.kind === "letCond") record(boundNames(expr.cond.pat), expr.cond.expr);
    if (expr.kind === "match") for (const { pat } of expr.arms) record(boundNames(pat), expr.scrutinee);
    if (expr.kind === "for") record(boundNames(expr.pat), expr.iter);
    if (expr.kind === "assign") record([variableOf(expr.place) ?? ""], expr.value);
    return mapParts(expr, inExpr);
  };
  const inStmt = (stmt: Stmt): Stmt => {
    if (stmt.kind === "let" && stmt.init !== null) record(boundNames(stmt.pat), stmt.init);
    if (stmt.kind === "letElse") record(boundNames(stmt.pat), stmt.init);
    return stmt;
  };
  inExpr(body);
}
