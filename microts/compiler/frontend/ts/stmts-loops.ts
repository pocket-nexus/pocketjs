// Loops, labels and jumps. Each loop is exactly one
// statement, so that a label around it names the loop.
import ts from "typescript";
import type { HirBlock, HirExpr } from "../../hir/nodes.ts";
import { bug } from "../../support/assert.ts";
import { lowerCondition } from "./conditions.ts";
import type { FnContext } from "./context.ts";
import { bindLocal, declareInPlace, isLexical } from "./decls.ts";
import { lowerExpr, lowerStatements, lowerStmt, synth } from "./dispatch.ts";
import { assignPattern, bindPattern } from "./patterns.ts";
import { assignTo } from "./places.ts";
import { emitDropped } from "./stmts.ts";

export function lowerWhile(cx: FnContext, node: ts.WhileStatement): void {
  const cond = lowerCondition(cx, node.expression);
  cx.emit(cx.hir.stmt("while", { cond, body: loopBody(cx, node.statement) }, cx.span(node)));
}

export function lowerDoWhile(cx: FnContext, node: ts.DoStatement): void {
  const body = loopBody(cx, node.statement);
  cx.emit(cx.hir.stmt("doWhile", { body, cond: lowerCondition(cx, node.expression) }, cx.span(node)));
}

export function lowerFor(cx: FnContext, node: ts.ForStatement): void {
  const { initializer, condition, incrementor } = node;
  const { stmts: init } = cx.collect(() => {
    if (initializer === undefined) return;
    // JavaScript gives each iteration its own copy of these variables.
    if (ts.isVariableDeclarationList(initializer)) declareInPlace(cx, initializer, "loop");
    else emitDropped(cx, lowerExpr(cx, initializer, cx.types.unit));
  });
  const cond = condition === undefined ? null : lowerCondition(cx, condition);
  const step = incrementor === undefined ? null : lowerExpr(cx, incrementor, cx.types.unit);
  cx.emit(cx.hir.stmt("for", { init, cond, step, body: loopBody(cx, node.statement) }, cx.span(node)));
}

export function lowerForOf(cx: FnContext, node: ts.ForOfStatement): void {
  const { hir, types } = cx;
  const { initializer } = node;
  if (node.awaitModifier !== undefined) return void cx.unsupported(node, "`for await`", "iterate an array of tasks with `for…of` and `await` each of them in the body");
  const iterable = iterableOf(cx, node.expression);
  const ty = types.elementType(iterable.ty) ?? types.error;
  const declared = ts.isVariableDeclarationList(initializer) ? initializer : null;
  const name = declared?.declarations[0]?.name;
  const mutable = declared !== null && (declared.flags & ts.NodeFlags.Const) === 0;

  if (declared !== null && name !== undefined && ts.isIdentifier(name) && isLexical(declared)) {
    const binder = bindLocal(cx, name, { ty, mutable, origin: "binder" });
    return cx.emit(hir.stmt("forOf", { binder, iterable, body: loopBody(cx, node.statement) }, cx.span(node)));
  }
  const span = cx.span(initializer);
  const binder = cx.local({ name: "item", ty, mutable: false, origin: "temp", span });
  const body = loopBody(cx, node.statement, () => {
    const item = hir.localRef(binder, span);
    if (declared !== null) {
      if (!isLexical(declared) || name === undefined) declareInPlace(cx, declared, "binder");
      else bindPattern(cx, name, item, { kind: "bind", mutable });
    } else if (!ts.isVariableDeclarationList(initializer)) {
      const isPattern = ts.isArrayLiteralExpression(initializer) || ts.isObjectLiteralExpression(initializer);
      emitDropped(cx, isPattern ? assignPattern(cx, initializer, item, true) : assignTo(cx, initializer, item, initializer));
    }
  });
  cx.emit(hir.stmt("forOf", { binder, iterable, body }, cx.span(node)));
}

/** The array a `for…of` runs over. A string is iterated by code point. */
function iterableOf(cx: FnContext, node: ts.Expression): HirExpr {
  const { hir, types } = cx;
  const value = synth(cx, node);
  const ty = types.get(value.ty);
  const chars = (text: HirExpr): HirExpr => hir.expr("intrinsic", { op: "str.chars", typeArgs: [], args: [text] }, types.array(types.str), cx.span(node));
  switch (ty.kind) {
    case "error":
    case "array":
    case "fixed":
      return value;
    case "str":
      return chars(value);
    case "cap":
      return ty.inner === types.str ? chars(hir.coerce("cap-to-plain", value, types.str)) : value;
    case "enum":
      if (types.enumDef(ty.def).variants.every((variant) => typeof variant === "string")) return chars(hir.coerce("enum-to-str", value, types.str));
      break;
    case "tuple":
      // An empty literal has no element type, and the body does not run.
      if (ty.elems.length === 0) return hir.coerce("fixed-to-array", value, types.array(types.never));
      return cx.unsupported(node, "iterating over a tuple whose elements have different types", "read its elements by position, or annotate the array with the type of its elements");
    default:
      break;
  }
  return cx.unsupported(node, `iterating over a value of type ${cx.program.typeText(value.ty)}`, "iterate an array or a string");
}

/** `prologue` runs at the start of each iteration. */
function loopBody(cx: FnContext, node: ts.Statement, prologue: () => void = () => {}): HirBlock {
  return cx.withJumpTarget({ kind: "loop", label: null }, () =>
    cx.block(cx.span(node), () => {
      prologue();
      if (ts.isBlock(node)) lowerStatements(cx, node.statements);
      else lowerStmt(cx, node);
    }),
  );
}

export function lowerLabeled(cx: FnContext, node: ts.LabeledStatement): void {
  const label = node.label.text;
  const span = cx.span(node.statement);
  const { stmts } = cx.collect(() => cx.withJumpTarget({ kind: "label", label }, () => lowerStmt(cx, node.statement)));
  const [only, second] = stmts;
  const body = only !== undefined && second === undefined ? only : cx.hir.stmt("block", { block: cx.hir.block(stmts, span) }, span);
  cx.emit(cx.hir.stmt("labeled", { label, body }, cx.span(node)));
}

export function lowerJump(cx: FnContext, node: ts.BreakStatement | ts.ContinueStatement): void {
  const kind = ts.isBreakStatement(node) ? "break" : "continue";
  const label = node.label?.text ?? null;
  // TypeScript rejects a jump without a target.
  if (cx.jumpTarget(kind, label) === null) return bug(`a ${kind} leaves no statement`);
  cx.emit(cx.hir.stmt(kind, { label }, cx.span(node)));
}
