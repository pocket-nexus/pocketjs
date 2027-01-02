// The syntax tree of a generated program. A node is a sequence of fixed text and child nodes,
// and an expression carries its type. The tree has what the shrinker needs: which parts are
// expressions of which type, which are statements, and which members of a list belong to one
// declaration (a field and its value in every object literal, a parameter and its argument in
// every call).

import { unreachable } from "../../support/assert.ts";

/** An expression. `ty` is the text of its type, which identifies the type within a program. */
export interface Expr {
  readonly kind: "expr";
  readonly ty: string;
  readonly parts: readonly Part[];
}

export interface Stmt {
  readonly kind: "stmt";
  readonly parts: readonly Part[];
}

/** Statements in braces. */
export interface Block {
  readonly kind: "block";
  readonly stmts: readonly Stmt[];
  /** The body of a loop or of a function: the guest counts each run of it. */
  readonly counted: boolean;
}

export interface Item {
  /** Items with one tag are removed together in the whole program. Null: the item stands alone. */
  readonly tag: string | null;
  readonly parts: readonly Part[];
}

export interface List {
  readonly kind: "list";
  readonly separator: string;
  readonly items: readonly Item[];
}

/** Text that the guest gets in another form, for the differences between the languages. */
export interface Variant {
  readonly kind: "variant";
  readonly source: string;
  readonly guest: string;
}

export type Part = string | Expr | Block | List | Variant;

export interface Program {
  readonly seed: number;
  readonly profile: string;
  /** The declarations of the module, in order. */
  readonly stmts: readonly Stmt[];
  /** The smallest expression of a type, by the text of the type. */
  readonly simplest: ReadonlyMap<string, Expr>;
  /** The exported functions without parameters, in order. */
  readonly cases: readonly string[];
}

export const expr = (ty: string, ...parts: readonly Part[]): Expr => ({ kind: "expr", ty, parts });
export const stmt = (...parts: readonly Part[]): Stmt => ({ kind: "stmt", parts });
export const block = (stmts: readonly Stmt[], counted = false): Block => ({ kind: "block", stmts, counted });
export const variant = (source: string, guest: string): Variant => ({ kind: "variant", source, guest });
export const item = (tag: string | null, ...parts: readonly Part[]): Item => ({ tag, parts });
export const list = (items: readonly Item[], separator = ", "): List => ({ kind: "list", separator, items });
/** A list whose members can be removed one by one. */
export const exprs = (items: readonly Expr[]): List => list(items.map((node) => item(null, node)));

/** The two texts of one program: the module the compiler gets, and the script the guest runs. */
export type Form = "source" | "guest";

export function printProgram(program: Program, form: Form): string {
  return `${program.stmts.map((node) => printParts(node.parts, form, "")).join("\n")}\n`;
}

export const print = (node: Expr | Stmt, form: Form = "source"): string => printParts(node.parts, form, "");

function printParts(parts: readonly Part[], form: Form, indent: string): string {
  return parts.map((part) => printPart(part, form, indent)).join("");
}

function printPart(part: Part, form: Form, indent: string): string {
  if (typeof part === "string") return part;
  switch (part.kind) {
    case "expr":
      return printParts(part.parts, form, indent);
    case "list":
      return part.items.map(({ parts }) => printParts(parts, form, indent)).join(part.separator);
    case "variant":
      return form === "guest" ? part.guest : part.source;
    case "block": {
      const inner = `${indent}  `;
      const lines = part.stmts.map(({ parts }) => `${inner}${printParts(parts, form, inner)}\n`);
      if (part.counted && form === "guest") lines.unshift(`${inner}$tick();\n`);
      return lines.length === 0 ? "{}" : `{\n${lines.join("")}${indent}}`;
    }
    default:
      return unreachable(part, "part");
  }
}

/** The number of nodes a shrinker could remove. */
export function sizeOf(program: Program): number {
  const size = (parts: readonly Part[]): number => parts.reduce((sum, part) => sum + sizeOfPart(part), 0);
  const sizeOfPart = (part: Part): number => {
    if (typeof part === "string") return 0;
    switch (part.kind) {
      case "expr":
        return 1 + size(part.parts);
      case "list":
        return part.items.reduce((sum, { parts }) => sum + 1 + size(parts), 0);
      case "variant":
        return 0;
      case "block":
        return part.stmts.reduce((sum, { parts }) => sum + 1 + size(parts), 0);
      default:
        return unreachable(part, "part");
    }
  };
  return program.stmts.reduce((sum, { parts }) => sum + 1 + size(parts), 0);
}
