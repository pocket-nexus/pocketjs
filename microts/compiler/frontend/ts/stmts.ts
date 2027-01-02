// Statements: the table of the kinds, declarations of variables, and the statements without
// a file of their own.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import { bug } from "../../support/assert.ts";
import { defineClass } from "./classes.ts";
import { coerceTo, widenInferred } from "./coerce.ts";
import { lowerCondition } from "./conditions.ts";
import type { FnContext } from "./context.ts";
import { absentGlobal, bindVariable, earlyBinding, initialise, isAmbient, isLexical, placeDeclaration, rejectVar, withoutParentheses } from "./decls.ts";
import { check, lowerBlock, lowerExpr, lowerStatements, synth } from "./dispatch.ts";
import type { DeclarationUnit, VariableForm } from "./entities.ts";
import { toText } from "./exprs-kit.ts";
import { bindPattern } from "./patterns.ts";
import { lowerReturn } from "./returns.ts";
import { defineFunction } from "./signatures.ts";
import { lowerDoWhile, lowerFor, lowerForOf, lowerJump, lowerLabeled, lowerWhile } from "./stmts-loops.ts";
import { lowerSwitch } from "./stmts-switch.ts";
import { lowerThrow } from "./stmts-throw.ts";
import { rejectedStatement, statement, type StmtTable } from "./table.ts";

/** Nothing of the declaration exists at run time. */
const NO_CODE = (): void => {};

export const STATEMENTS: StmtTable = new Map([
  statement(ts.SyntaxKind.VariableStatement, ts.isVariableStatement, lowerVariableStatement),
  statement(ts.SyntaxKind.ExpressionStatement, ts.isExpressionStatement, lowerExpressionStatement),
  statement(ts.SyntaxKind.ReturnStatement, ts.isReturnStatement, (cx, node) => lowerReturn(cx, node.expression ?? null, node)),
  statement(ts.SyntaxKind.IfStatement, ts.isIfStatement, lowerIf),
  statement(ts.SyntaxKind.Block, ts.isBlock, lowerBlockStatement),
  statement(ts.SyntaxKind.EmptyStatement, ts.isEmptyStatement, NO_CODE),
  statement(ts.SyntaxKind.ThrowStatement, ts.isThrowStatement, lowerThrow),

  // Loops and jumps
  statement(ts.SyntaxKind.WhileStatement, ts.isWhileStatement, lowerWhile),
  statement(ts.SyntaxKind.DoStatement, ts.isDoStatement, lowerDoWhile),
  statement(ts.SyntaxKind.ForStatement, ts.isForStatement, lowerFor),
  statement(ts.SyntaxKind.ForOfStatement, ts.isForOfStatement, lowerForOf),
  statement(ts.SyntaxKind.SwitchStatement, ts.isSwitchStatement, lowerSwitch),
  statement(ts.SyntaxKind.LabeledStatement, ts.isLabeledStatement, lowerLabeled),
  statement(ts.SyntaxKind.BreakStatement, ts.isBreakStatement, lowerJump),
  statement(ts.SyntaxKind.ContinueStatement, ts.isContinueStatement, lowerJump),

  // Declarations
  statement(ts.SyntaxKind.FunctionDeclaration, ts.isFunctionDeclaration, (cx, node) => {
    // A rejected declaration has no function.
    const fn = cx.program.functions.get(node);
    if (fn !== undefined) defineFunction(fn);
  }),
  statement(ts.SyntaxKind.ClassDeclaration, ts.isClassDeclaration, defineClass),
  statement(ts.SyntaxKind.ExportAssignment, ts.isExportAssignment, lowerDefaultExport),
  statement(ts.SyntaxKind.EnumDeclaration, ts.isEnumDeclaration, NO_CODE),
  statement(ts.SyntaxKind.InterfaceDeclaration, ts.isInterfaceDeclaration, NO_CODE),
  statement(ts.SyntaxKind.TypeAliasDeclaration, ts.isTypeAliasDeclaration, NO_CODE),
  statement(ts.SyntaxKind.ImportDeclaration, ts.isImportDeclaration, NO_CODE),
  statement(ts.SyntaxKind.ExportDeclaration, ts.isExportDeclaration, NO_CODE),

  // Rejected
  statement(ts.SyntaxKind.TryStatement, ts.isTryStatement, lowerTry),
  rejectedStatement(ts.SyntaxKind.ForInStatement, "`for…in`", "iterate an array of the keys with `for…of`, or name the properties"),
  rejectedStatement(ts.SyntaxKind.WithStatement, "`with`", "write the object before each property"),
  rejectedStatement(ts.SyntaxKind.DebuggerStatement, "`debugger`", "remove the statement, or write a log message"),
  statement(ts.SyntaxKind.ModuleDeclaration, ts.isModuleDeclaration, lowerNamespace),
  rejectedStatement(ts.SyntaxKind.NamespaceExportDeclaration, "`export as namespace`", "use `export` in a module"),
  rejectedStatement(ts.SyntaxKind.ImportEqualsDeclaration, "`import … = …`", "use `import { … } from`"),
]);

/**
 * Makes the bindings of a declaration and emits the statements that give them their values.
 * `decls.ts` calls it once per declaration, at the statement or when the type of a name is
 * needed earlier; the statements are placed by the caller.
 */
export function lowerDeclarator(cx: FnContext, node: DeclarationUnit["node"], form: VariableForm): void {
  const value = ts.isExportAssignment(node) ? node.expression : (node.initializer ?? null);
  const annotation = ts.isExportAssignment(node) || node.type === undefined ? null : cx.lowerTypeNode(node.type);
  if (ts.isVariableDeclaration(node) && !ts.isIdentifier(node.name)) {
    if (value === null) return bug("a pattern has no initialiser");
    return bindPattern(cx, node.name, annotation === null ? synth(cx, value) : check(cx, value, annotation), { kind: "declare", form });
  }
  const name = ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) ? node.name : ts.isVariableDeclaration(node) ? bug("a pattern was handled above") : node;
  if (annotation !== null) {
    // The name exists before its value: a function in the initialiser can refer to it.
    const binding = bindVariable(cx, name, annotation, form);
    if (value !== null) return initialise(cx, binding, check(cx, value, annotation), node);
    if (!ts.isExportAssignment(node) && node.exclamationToken !== undefined) {
      cx.unsupported(node, "`!` in the declaration of a variable", "give the variable a value, or declare its type with `| undefined`");
    }
    return initialise(cx, binding, form.scope === "module" ? absentGlobal(cx, annotation, node) : null, node);
  }
  if (value === null) {
    bindVariable(cx, name, cx.types.error, form);
    return void cx.unsupported(node, "a variable without a type and without an initial value", "write its type, for example `let x: i32;`");
  }
  const lowered = widenText(cx, widenInferred(cx, synth(cx, value)), name);
  const early = earlyBinding(cx, name);
  if (early !== null) return initialise(cx, early.binding, coerceTo(cx, lowered, early.ty, node), node);
  initialise(cx, bindVariable(cx, name, lowered.ty, form), lowered, node);
}

/** `let k = o.kind` is a `string` where the field has the type of its initialiser, `readonly kind = "a"`. */
function widenText(cx: FnContext, value: HirExpr, name: ts.Node): HirExpr {
  return cx.types.get(value.ty).kind === "enum" && (cx.tsType(name).flags & ts.TypeFlags.String) !== 0 ? toText(cx, value) : value;
}

function lowerVariableStatement(cx: FnContext, node: ts.VariableStatement): void {
  const { declarationList } = node;
  if (isAmbient(node)) return void cx.unsupported(node, "`declare` of a variable in a source module", "declare the variable in a `.d.ts` file and import it");
  if (!isLexical(declarationList)) return void rejectVar(cx, declarationList);
  for (const declaration of declarationList.declarations) {
    if (!consumedByMacro(cx, declaration.initializer, declaration)) placeDeclaration(cx, declaration);
  }
}

function lowerExpressionStatement(cx: FnContext, { expression }: ts.ExpressionStatement): void {
  if (consumedByMacro(cx, expression, null)) return;
  emitDropped(cx, lowerExpr(cx, expression, cx.types.unit));
}

/** Emits an expression whose value nothing uses. The statements of a desugaring that leaves no value become statements of the block. */
export function emitDropped(cx: FnContext, value: HirExpr): void {
  const isOnlyStatements = value.kind === "seq" && value.value.kind === "literal" && value.value.value.kind === "unit";
  if (isOnlyStatements) for (const stmt of value.stmts) cx.emit(stmt);
  else cx.emit(cx.hir.exprStmt(value));
}

function lowerDefaultExport(cx: FnContext, node: ts.ExportAssignment): void {
  if (node.isExportEquals === true) return void cx.unsupported(node, "`export =`", "use `export` or `export default`");
  // `export default name` exports a declaration that has its own statement.
  if (cx.program.units.has(node) || cx.program.functions.has(withoutParentheses(node.expression))) placeDeclaration(cx, node);
}

function lowerIf(cx: FnContext, node: ts.IfStatement): void {
  const cond = lowerCondition(cx, node.expression);
  const then = lowerBlock(cx, node.thenStatement);
  const otherwise = node.elseStatement === undefined ? null : lowerBlock(cx, node.elseStatement);
  cx.emit(cx.hir.stmt("if", { cond, then, else: otherwise }, cx.span(node)));
}

function lowerBlockStatement(cx: FnContext, node: ts.Block): void {
  const block = cx.block(cx.span(node), () => lowerStatements(cx, node.statements));
  cx.emit(cx.hir.stmt("block", { block }, block.span));
}

/** A trap ends the program, so nothing can be caught. The blocks are lowered to report what else is in them. */
function lowerTry(cx: FnContext, node: ts.TryStatement): void {
  cx.unsupported(node, "`try`", "a `throw` ends the program; return a value that says what failed, such as `T | undefined`");
  lowerBlockStatement(cx, node.tryBlock);
  if (node.finallyBlock !== undefined) lowerBlockStatement(cx, node.finallyBlock);
}

function lowerNamespace(cx: FnContext, node: ts.ModuleDeclaration): void {
  // `declare global` and a namespace of types have no code.
  const hasCode = node.body !== undefined && ts.isModuleBlock(node.body) && node.body.statements.some((inner) => !ts.isInterfaceDeclaration(inner) && !ts.isTypeAliasDeclaration(inner));
  const isGlobal = (node.flags & ts.NodeFlags.GlobalAugmentation) !== 0;
  if (hasCode && !isGlobal && !isAmbient(node)) cx.unsupported(node.name, "a namespace", "put the declarations in a module of their own");
}

/** A call of a compiler macro of the dialect, with the declaration it initialises. */
function consumedByMacro(cx: FnContext, value: ts.Expression | undefined, target: ts.VariableDeclaration | null): boolean {
  const { hooks, known } = cx.program;
  if (hooks === null || value === undefined || !ts.isCallExpression(value)) return false;
  const api = known.classifyCallee(value);
  return api !== undefined && hooks.macro(cx, value, api, target);
}
