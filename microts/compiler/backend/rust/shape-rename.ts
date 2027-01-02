// Second names. A `let` that gives the value of one variable to another one is needed where
// the two differ afterwards: a copy of a variable that is written later, or the start of a
// variable that is. Otherwise both are one variable.

import { bug } from "../../support/assert.ts";
import type { Stmt } from "./ast.ts";
import { block, path } from "./build.ts";
import { mapParts, type Mapper, mapStmt, variableOf } from "./rust-walk.ts";
import { type Access, type BodyFacts, Evaluation } from "./shape-effects.ts";
import type { Line } from "./shape-fold.ts";

export class Renaming {
  constructor(
    private readonly facts: BodyFacts,
    private readonly uses: Map<string, number>,
  ) {}

  /** `isBody`: a variable that the lines do not declare is a parameter. Returns whether a variable is gone. */
  merge(lines: Line[], isBody: boolean): boolean {
    let isChanged = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line?.kind !== "stmt" || line.stmt.kind !== "let" || !this.mergeOne(lines, i, line.stmt, isBody)) continue;
      lines.splice(i, 1);
      i--;
      isChanged = true;
    }
    return isChanged;
  }

  private mergeOne(lines: Line[], at: number, stmt: Extract<Stmt, { readonly kind: "let" }>, isBody: boolean): boolean {
    const { facts } = this;
    const { pat, init } = stmt;
    const source = init === null ? null : variableOf(init);
    if (init === null || source === null || pat.kind !== "ident" || pat.byRef || !facts.variables.has(source)) return false;
    const target = pat.name;
    if (this.kindOf(source) !== this.kindOf(target)) return false;
    const declared = lines.findIndex((line, i) => i < at && declares(line, source));
    // A value that is not looked at again under its first name is one variable with two names.
    const isLast = this.uses.get(source) === 1 || ((declared >= 0 || isBody) && !lines.slice(at + 1).some((line) => mentions(line, source)));
    const isWritten = facts.mutable.has(source) || facts.mutable.has(target);
    if (isLast && declared < 0 && isWritten && !facts.mutable.has(source)) return false;
    const isOwned = facts.moves.has(init) || facts.exclusive.has(target);
    if (!isLast && (isOwned || (isWritten && (facts.mutable.has(target) || this.changes(lines, at + 1, source, target))))) return false;
    const isNamed = !facts.temporaries.has(source) && !facts.temporaries.has(target);
    // The source gave a value that goes on to change a name for what it becomes.
    if (isNamed && isWritten && (isOwned || facts.mutable.has(target))) return false;
    const keepsTarget = isLast && declared >= 0 && facts.temporaries.has(source) && !facts.temporaries.has(target);
    const [from, to] = keepsTarget ? [source, target] : [target, source];
    // What the declaration itself names is not the variable it declares.
    this.rename(lines, keepsTarget ? declared + 1 : at + 1, from, to);
    if (declared >= 0) lines[declared] = declaration(lines[declared], to, isWritten);
    if (isWritten) facts.mutable.add(to);
    this.uses.set(to, (this.uses.get(source) ?? 0) + (this.uses.get(target) ?? 0) - 1);
    this.uses.delete(from);
    return true;
  }

  /** Whether `source` can be written as long as `target`, or a reference to it, is used. The lines begin at `start`. */
  private changes(lines: readonly Line[], start: number, source: string, target: string): boolean {
    const evaluation = new Evaluation(this.facts);
    const holders = [...this.facts.origins].filter(([, accesses]) => accesses.some(({ path: [root] }) => root === target)).map(([name]) => name);
    const end = lines.findLastIndex((line) => [target, ...holders].some((name) => mentions(line, name)));
    for (const [i, line] of lines.slice(start, end + 1).entries()) {
      const expr = line.kind === "tail" ? line.expr : line.stmt.kind === "expr" ? line.stmt.expr : null;
      // The last statement writes the variable after it has read the other one.
      const isLastWrite = start + i === end && expr?.kind === "assign" && variableOf(expr.place) === source;
      evaluation.inside(isLastWrite ? expr.value : line.kind === "tail" ? line.expr : block([line.stmt]));
    }
    return evaluation.effects().accesses.some(({ path: [root], use }) => root === source && use === "exclusive");
  }

  /** How a variable holds its value: two of different kinds have different types. */
  private kindOf(name: string): string {
    const { shared, exclusive, stored } = this.facts;
    return `${shared.has(name) ? "shared" : exclusive.has(name) ? "exclusive" : "value"} ${stored.has(name) ? "stored" : ""}`;
  }

  private rename(lines: Line[], start: number, from: string, to: string): void {
    const { facts } = this;
    const map: Mapper = (expr) => {
      const next = variableOf(expr) === from ? path(to) : mapParts(expr, map);
      if (next !== expr) for (const known of [facts.moves, facts.ordered, facts.plain]) if (known.has(expr)) known.add(next);
      return next;
    };
    for (let i = start; i < lines.length; i++) {
      const line = lines[i];
      if (line !== undefined) lines[i] = line.kind === "tail" ? { kind: "tail", expr: map(line.expr) } : { kind: "stmt", stmt: mapStmt(line.stmt, map) };
    }
    const moved = ({ path: [root, ...rest], use }: Access): Access => ({ path: [root === from ? to : (root ?? to), ...rest], use });
    for (const [name, accesses] of [...facts.origins]) facts.origins.set(name, accesses.map(moved));
    const own = facts.origins.get(from);
    if (own !== undefined) facts.origins.set(to, [...(facts.origins.get(to) ?? []), ...own]);
  }
}

function declares(line: Line, name: string): boolean {
  return line.kind === "stmt" && line.stmt.kind === "let" && line.stmt.pat.kind === "ident" && !line.stmt.pat.byRef && line.stmt.pat.name === name;
}

function declaration(line: Line | undefined, name: string, mutable: boolean): Line {
  if (line?.kind !== "stmt" || line.stmt.kind !== "let" || line.stmt.pat.kind !== "ident") bug("a variable without its declaration");
  const { stmt } = line;
  const { pat } = line.stmt;
  return { kind: "stmt", stmt: { ...stmt, pat: { ...pat, name, mutable: pat.mutable || mutable } } };
}

/** Whether a line names a variable, at any depth. */
export function mentions(line: Line, name: string): boolean {
  let found = false;
  const visit: Mapper = (expr) => {
    if (found || variableOf(expr) === name) found = true;
    else mapParts(expr, visit);
    return expr;
  };
  if (line.kind === "tail") visit(line.expr);
  else mapStmt(line.stmt, visit);
  return found;
}
