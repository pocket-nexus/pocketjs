import type { Expr, Item, Pattern, RustFile, Stmt, Type } from "./ast.ts";
import { type Doc, layout } from "./doc.ts";
import { exprDoc, stmtDoc } from "./print-expr.ts";
import { fileDoc, itemDoc } from "./print-item.ts";
import { patternDoc } from "./print-pattern.ts";
import { typeDoc } from "./print-type.ts";
import { mapStmt } from "./rust-walk.ts";
import { spelled, spelledItem } from "./text-forms.ts";

// Rust source from the syntax tree: four-space indentation, one statement per line,
// parentheses only where precedence or an ambiguity of Rust's grammar needs them, and
// lists, operator runs and method chains broken when a line would exceed WIDTH. The nodes
// for texts get their Rust first: see text-forms.ts.

const WIDTH = 100;

const print = (doc: Doc): string => layout(doc, WIDTH);

/** The file text, ending in a line break. */
export function printFile(file: RustFile): string {
  return print(fileDoc({ ...file, items: file.items.map(spelledItem) }));
}

/** A module-level item, without a trailing line break. */
export function printItem(item: Item): string {
  return print(itemDoc(spelledItem(item)));
}

export function printStmt(stmt: Stmt): string {
  return print(stmtDoc(mapStmt(stmt, spelled)));
}

export function printExpr(expr: Expr): string {
  return print(exprDoc(spelled(expr)));
}

export function printType(ty: Type): string {
  return print(typeDoc(ty));
}

export function printPattern(pat: Pattern): string {
  return print(patternDoc(pat));
}
