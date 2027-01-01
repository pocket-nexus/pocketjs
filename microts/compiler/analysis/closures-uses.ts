// What the closure analysis needs to know about the text of a program: where functions and
// locals are named and for what, and where locals are assigned. One walk collects it; the
// later steps read the lists and never walk the program for it again.

import type { DefId, LocalId } from "../support/ids.ts";
import { intrinsicInfo } from "../hir/intrinsics.ts";
import {
  type HirCallExpr,
  type HirDef,
  type HirExpr,
  type HirFnDef,
  type HirFnRefExpr,
  type HirGlobalExpr,
  type HirIntrinsicExpr,
  type HirLambdaExpr,
  type HirLocalExpr,
  type HirProgram,
  type HirStmt,
  isCoreExpr,
} from "../hir/nodes.ts";
import { forEachChildExpr, forEachChildStmt, forEachSfcExpr, forEachStmtExpr, seqStmts } from "../hir/visit.ts";

/** An expression that names a function or a variable. */
export type NameExpr = HirLocalExpr | HirGlobalExpr | HirLambdaExpr | HirFnRefExpr;

/** What surrounds a name, as far as it matters for a function value. */
export type NameUse =
  | { readonly kind: "callee"; readonly call: HirCallExpr }
  | { readonly kind: "arg"; readonly call: HirCallExpr; readonly index: number }
  /** An argument at a callback position of an intrinsic. */
  | { readonly kind: "callback"; readonly call: HirIntrinsicExpr; readonly index: number }
  /** The initialiser of a binding that is never reassigned. */
  | { readonly kind: "bindLocal"; readonly local: LocalId }
  | { readonly kind: "bindGlobal"; readonly def: DefId }
  /**
   * An operand of a dialect operation. Every such operand escapes: no dialect operation is
   * known to run a function only before it returns. An analysis of a dialect that
   * establishes this (`solid.batch`, `solid.untrack`) admits the operand where the escape
   * analysis reads this use (`addUse` in closures-escape.ts), and gives the operation a
   * run of the lambda (`collectRuns` in closures-regions.ts).
   */
  | { readonly kind: "dialect"; readonly op: HirExpr }
  /** Any other position: the value is needed at run time. */
  | { readonly kind: "value" };

export interface NameSite {
  readonly expr: NameExpr;
  /** The function whose body contains the expression. */
  readonly fn: DefId;
  readonly use: NameUse;
}

/** An assignment whose target is the variable itself, not a path below it. */
export interface AssignSite {
  readonly expr: HirExpr;
  readonly fn: DefId;
  readonly local: LocalId;
}

export interface ProgramUses {
  /** In definition order, and in evaluation order within a function. */
  readonly names: readonly NameSite[];
  readonly assigns: readonly AssignSite[];
  /** Locals with a `let` that has an initialiser; the statement and its function. */
  readonly inits: ReadonlyMap<LocalId, { readonly stmt: HirStmt; readonly fn: DefId }>;
  /** Functions that run as the setup of a component. */
  readonly components: ReadonlySet<DefId>;
}

const VALUE: NameUse = { kind: "value" };

export function collectUses(program: HirProgram): ProgramUses {
  const names: NameSite[] = [];
  const assigns: AssignSite[] = [];
  const inits = new Map<LocalId, { readonly stmt: HirStmt; readonly fn: DefId }>();
  const components = new Set<DefId>();
  if (program.entry.kind === "app") components.add(program.entry.component);

  for (const def of program.defs) if (def.kind === "fn") walk(def);
  // The root component can be a module-level binding of a function.
  for (const { expr, use } of names) {
    if (use.kind === "bindGlobal" && components.has(use.def) && (expr.kind === "lambda" || expr.kind === "fnRef")) components.add(expr.def);
  }
  return { names, assigns, inits, components };

  function walk(fn: HirFnDef): void {
    const exprIn = (expr: HirExpr, use: NameUse): void => {
      if (isName(expr)) return void names.push({ expr, fn: fn.id, use });
      seqStmts(expr).forEach(stmtIn);
      switch (expr.kind) {
        case "call":
          exprIn(expr.callee, { kind: "callee", call: expr });
          return expr.args.forEach((arg, index) => exprIn(arg, { kind: "arg", call: expr, index }));
        case "intrinsic": {
          const { callbacks } = intrinsicInfo(expr.op);
          return expr.args.forEach((arg, index) => exprIn(arg, callbacks.includes(index) ? { kind: "callback", call: expr, index } : VALUE));
        }
        case "assign": {
          const local = assignedLocal(expr.place);
          if (local !== null) assigns.push({ expr, fn: fn.id, local });
          break;
        }
        case "solid.component":
          if (expr.callee.kind === "fnRef" || expr.callee.kind === "lambda") components.add(expr.callee.def);
          break;
        default:
          // The other kinds have no position that is special to a function value.
          break;
      }
      const inner: NameUse = isCoreExpr(expr) ? VALUE : { kind: "dialect", op: expr };
      forEachChildExpr(expr, (child) => exprIn(child, inner));
    };
    const stmtIn = (stmt: HirStmt): void => {
      const use = stmtUse(program, stmt);
      if (stmt.kind === "let" && stmt.init !== null) inits.set(stmt.local, { stmt, fn: fn.id });
      forEachStmtExpr(stmt, (expr) => exprIn(expr, use));
      forEachChildStmt(stmt, stmtIn);
    };
    if (fn.vue !== null) forEachSfcExpr(fn.vue, (expr) => exprIn(expr, VALUE));
    fn.body.stmts.forEach(stmtIn);
  }
}

function stmtUse(program: HirProgram, stmt: HirStmt): NameUse {
  if (stmt.kind === "let" && !program.locals.get(stmt.local).mutable) return { kind: "bindLocal", local: stmt.local };
  if (stmt.kind === "globalInit") {
    const def = program.defs.get(stmt.def);
    if (def.kind === "global" && !def.mutable) return { kind: "bindGlobal", def: def.id };
  }
  return VALUE;
}

export function isName(expr: HirExpr): expr is NameExpr {
  return expr.kind === "local" || expr.kind === "global" || expr.kind === "lambda" || expr.kind === "fnRef";
}

/** The local an assignment gives a new value: the place without narrowings is the bare local. */
function assignedLocal(place: HirExpr): LocalId | null {
  let at = place;
  while (at.kind === "narrow") at = at.value;
  return at.kind === "local" ? at.local : null;
}

/** Whether `inner` is `outer` or is nested in it. */
export function isWithin(program: HirProgram, inner: DefId, outer: DefId): boolean {
  for (let at: DefId | null = inner; at !== null; ) {
    if (at === outer) return true;
    const def: HirDef = program.defs.get(at);
    at = def.kind === "fn" ? def.parent : null;
  }
  return false;
}
