// `switch`.
//
// The labels of HIR are constants. JavaScript evaluates the labels in order until one
// equals the operand, so a switch with a label that is no constant becomes one over the
// position of the label that matches.
import ts from "typescript";
import type { HirExpr, HirSwitchClause } from "../../hir/nodes.ts";
import { completesNormally } from "../../hir/verify-flow.ts";
import { TypeQuery } from "../../hir/verify-types.ts";
import type { TyId } from "../../support/ids.ts";
import type { TypeInterner } from "../../types/interner.ts";
import { isInteger } from "../../types/ty.ts";
import { absentValue, canBe } from "./absence.ts";
import type { FnContext } from "./context.ts";
import { constantInitialiser, hoist, namesOf } from "./decls.ts";
import { check, lowerStmt, synth } from "./dispatch.ts";
import { symbolAt } from "./resolve.ts";

/** The value of a constant label as JavaScript compares it; `undefined` is the absent value. */
type Constant = string | number | bigint | boolean | null | undefined;

interface Label {
  readonly expr: HirExpr;
  /** Null for a label that is no constant. */
  readonly constant: { readonly value: Constant } | null;
}

/** `labels` holds a null for `default`. */
interface ClauseGroup {
  readonly labels: readonly (Label | null)[];
  readonly nodes: readonly ts.CaseOrDefaultClause[];
}

export function lowerSwitch(cx: FnContext, node: ts.SwitchStatement): void {
  const { types, hir } = cx;
  const subject = comparable(cx, synth(cx, node.expression), node.expression);
  const groups = groupClauses(cx, node.caseBlock, subject.ty);
  const labels = groups.flatMap((group) => group.labels.filter((label) => label !== null));
  const isConstant = subject.ty === types.error || labels.every(({ constant, expr }) => constant !== null || expr.ty === types.error);

  // The clauses are one scope.
  rejectSkippedDeclarations(cx, node.caseBlock);
  hoist(cx, node.caseBlock.clauses.flatMap((clause) => [...clause.statements]), "local");
  const clauses = groups.map((group, i): HirSwitchClause => {
    const span = cx.span(group.nodes[0] ?? node);
    const body = cx.withJumpTarget({ kind: "switch", label: null }, () =>
      cx.block(span, () => {
        for (const clause of group.nodes) for (const statement of clause.statements) lowerStmt(cx, statement);
      }),
    );
    const tests = group.labels.flatMap((label) => {
      if (label === null) return [];
      if (!isConstant) return [hir.int(BigInt(labels.indexOf(label)), types.i32, label.expr.span)];
      return [label.constant === null ? label.expr : literalFor(cx, label.constant.value, subject.ty, label.expr)];
    });
    return { tests, isDefault: group.labels.includes(null), body, fallsThrough: i < groups.length - 1 && completesNormally(types, body.stmts), span };
  });
  const scrutinee = isConstant ? subject : matchPosition(cx, subject, labels);
  const exhaustive = isConstant && coversAll(types, subject.ty, labels);
  cx.emit(hir.stmt("switch", { scrutinee, clauses, exhaustive }, cx.span(node)));
}

/**
 * Reports a variable or class of one clause that another clause uses: JavaScript throws
 * there when the operand selected the later clause. One report per name, at its first use.
 */
function rejectSkippedDeclarations(cx: FnContext, { clauses }: ts.CaseBlock): void {
  const declared = new Map<ts.Symbol, { readonly clause: ts.CaseOrDefaultClause; readonly name: ts.Identifier }>();
  for (const clause of clauses) {
    for (const name of clause.statements.flatMap(lexicalNames)) {
      const symbol = cx.checker.getSymbolAtLocation(name);
      if (symbol !== undefined) declared.set(symbol, { clause, name });
    }
  }
  if (declared.size === 0) return;
  for (const clause of clauses) {
    const visit = (node: ts.Node): void => {
      if (ts.isTypeNode(node)) return;
      const symbol = ts.isIdentifier(node) ? symbolAt(cx.program.program, node) : undefined;
      const found = symbol === undefined ? undefined : declared.get(symbol);
      if (symbol !== undefined && found !== undefined && found.clause !== clause) {
        declared.delete(symbol);
        cx.error("MT2001", node, `the use of \`${found.name.text}\`, which another clause of the \`switch\` declares, is not supported`, {
          labels: [{ span: cx.span(found.name), message: "it has no value where this clause is skipped" }],
          help: "declare it before the `switch`, or put the clause in a block: `case …: { … }`",
        });
      }
      ts.forEachChild(node, visit);
    };
    clause.statements.forEach(visit);
  }
}

/** The names a statement declares for the code after it. A function is there from the start of the block. */
function lexicalNames(statement: ts.Statement): readonly ts.Identifier[] {
  if (ts.isClassDeclaration(statement)) return statement.name === undefined ? [] : [statement.name];
  if (!ts.isVariableStatement(statement) || (statement.declarationList.flags & ts.NodeFlags.BlockScoped) === 0) return [];
  return statement.declarationList.declarations.flatMap(({ name }) => namesOf(name));
}

/** `switch` compares with `===`, which the language has for values without an identity. */
function comparable(cx: FnContext, subject: HirExpr, at: ts.Node): HirExpr {
  const { types } = cx;
  if (subject.ty === types.error || subject.ty === types.never || new TypeQuery(types).isComparable(subject.ty)) return subject;
  cx.error("MT2040", at, `\`switch\` compares a value of type ${cx.program.typeText(subject.ty)} by its identity`, { help: "switch over a property of the object" });
  return cx.poisoned(at);
}

/** A clause without statements shares the body of the next one. */
function groupClauses(cx: FnContext, { clauses }: ts.CaseBlock, subject: TyId): readonly ClauseGroup[] {
  const groups: ClauseGroup[] = [];
  let labels: (Label | null)[] = [];
  let nodes: ts.CaseOrDefaultClause[] = [];
  for (const [i, clause] of clauses.entries()) {
    labels.push(ts.isCaseClause(clause) ? labelOf(cx, clause.expression, subject) : null);
    nodes.push(clause);
    if (clause.statements.length === 0 && i < clauses.length - 1) continue;
    groups.push({ labels, nodes });
    labels = [];
    nodes = [];
  }
  return groups;
}

// ------------------------------------------------------------------------------------
// Labels
// ------------------------------------------------------------------------------------

function labelOf(cx: FnContext, node: ts.Expression, subject: TyId): Label {
  const expr = check(cx, node, subject);
  return { expr, constant: constantOf(cx, expr) ?? constantOf(cx, constantInitialiser(cx, node)) };
}

/** The value of an expression built from literals. A conversion keeps the value JavaScript sees. */
function constantOf(cx: FnContext, expr: HirExpr | null): { readonly value: Constant } | null {
  if (expr === null) return null;
  if (expr.kind === "enumLit") return { value: cx.types.enumDef(expr.def).variants[expr.variant] };
  if (expr.kind === "coerce") return constantOf(cx, expr.value);
  if (expr.kind === "unary" && expr.op === "neg") {
    const operand = constantOf(cx, expr.operand);
    return typeof operand?.value === "bigint" || typeof operand?.value === "number" ? { value: -operand.value } : null;
  }
  if (expr.kind !== "literal") return null;
  const { value } = expr;
  if (value.kind === "null") return { value: null };
  return { value: value.kind === "unit" || value.kind === "none" ? undefined : value.value };
}

/** The constant as a literal of the type of the operand. */
function literalFor(cx: FnContext, value: Constant, ty: TyId, label: HirExpr): HirExpr {
  const { types, hir } = cx;
  const { span } = label;
  const target = types.get(ty);
  const absent = value === undefined ? "undefined" : value === null ? "null" : null;
  if (absent !== null) return canBe(cx, ty, absent) ? absentValue(cx, absent, ty, span) : label;
  if (target.kind === "option") return hir.coerce("some", literalFor(cx, value, target.inner, label), ty);
  if (target.kind === "newtype") return hir.coerce("newtype-wrap", literalFor(cx, value, types.newtype(target.def).base, label), ty);
  if (target.kind === "enum" && typeof value !== "bigint" && value !== undefined && value !== null) return hir.enumLit(target.def, value, span);
  if (target.kind === "enum" && typeof value === "bigint") return hir.enumLit(target.def, Number(value), span);
  if (isInteger(target) && (typeof value === "bigint" || typeof value === "number")) return hir.int(BigInt(value), ty, span);
  if (target.kind === "float" && (typeof value === "bigint" || typeof value === "number")) return hir.float(Number(value), ty, span);
  if (target.kind === "bool" && typeof value === "boolean") return hir.bool(value, span);
  if (target.kind === "str" && typeof value === "string") return hir.str(value, span);
  return label;
}

/** Whether the labels are every value of a type with finitely many. */
function coversAll(types: TypeInterner, ty: TyId, labels: readonly Label[]): boolean {
  const count = valueCount(types, ty);
  return count !== null && new Set(labels.map(({ constant }) => constant?.value)).size >= count;
}

function valueCount(types: TypeInterner, id: TyId): number | null {
  const ty = types.get(id);
  if (ty.kind === "never") return 0;
  if (ty.kind === "null") return 1;
  if (ty.kind === "bool") return 2;
  if (ty.kind === "enum") return types.enumDef(ty.def).variants.length;
  if (ty.kind === "newtype") return valueCount(types, types.newtype(ty.def).base);
  const inner = ty.kind === "option" ? valueCount(types, ty.inner) : null;
  return inner === null ? null : inner + 1;
}

/** The position of the first label that equals `subject`, and -1 when none does. */
function matchPosition(cx: FnContext, subject: HirExpr, labels: readonly Label[]): HirExpr {
  const { hir, types } = cx;
  const { span } = subject;
  return cx.sequence(span, () => {
    const held = cx.temp(subject, "subject");
    return labels.reduceRight<HirExpr>((other, { expr }, i) => {
      const cond = hir.binary("eq", hir.localRef(held, expr.span), expr, expr.span);
      return hir.expr("cond", { cond, then: hir.int(BigInt(i), types.i32, expr.span), else: other }, types.i32, expr.span);
    }, hir.int(-1n, types.i32, span));
  });
}
