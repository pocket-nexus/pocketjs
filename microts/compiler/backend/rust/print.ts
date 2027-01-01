import type { Expr, Item, Pattern, RustFile, Stmt, Type } from "./ast.ts";
import { type Doc, layout } from "./doc.ts";
import { exprDoc, stmtDoc } from "./print-expr.ts";
import { fileDoc, itemDoc } from "./print-item.ts";
import { patternDoc } from "./print-pattern.ts";
import { typeDoc } from "./print-type.ts";

// Rust source from the syntax tree: four-space indentation, one statement per line,
// parentheses only where precedence or an ambiguity of Rust's grammar needs them, and
// lists, operator runs and method chains broken when a line would exceed WIDTH.

const WIDTH = 100;

const print = (doc: Doc): string => layout(doc, WIDTH);

/** The file text, ending in a line break. */
export function printFile(file: RustFile): string {
  return print(fileDoc(file));
}

/** A module-level item, without a trailing line break. */
export function printItem(item: Item): string {
  return print(itemDoc(item));
}

export function printStmt(stmt: Stmt): string {
  return print(stmtDoc(stmt));
}

export function printExpr(expr: Expr): string {
  return print(exprDoc(expr));
}

export function printType(ty: Type): string {
  return print(typeDoc(ty));
}

export function printPattern(pat: Pattern): string {
  return print(patternDoc(pat));
}
