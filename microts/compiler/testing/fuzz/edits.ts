// Changes that make a program smaller. An edit names a node of the tree by its identity, so
// edits of one program can be applied together.

import { unreachable } from "../../support/assert.ts";
import { type Expr, type Item, type Part, print, type Program, type Stmt } from "./tree.ts";

export type Edit =
  /** Statements in the place of each of these; none removes it. */
  | { readonly kind: "stmts"; readonly nodes: readonly Stmt[]; readonly by: readonly Stmt[] }
  | { readonly kind: "item"; readonly node: Item }
  /** A field with its value in every literal, or a parameter with every argument for it. */
  | { readonly kind: "tag"; readonly tag: string }
  | { readonly kind: "expr"; readonly node: Expr; readonly by: Expr };

/** Edits of one kind, the largest first. */
export type Pass = (program: Program) => Iterable<Edit>;

export const PASSES: readonly Pass[] = [unusedDeclarations, runsOfStatements, unusedDeclarations, tags, innerStatements, unusedDeclarations, items, simplerExpressions];

export function applyEdits(program: Program, edits: readonly Edit[]): Program {
  const stmts = new Map<Stmt, readonly Stmt[]>();
  const removedItems = new Set<Item>();
  const removedTags = new Set<string>();
  const exprs = new Map<Expr, Expr>();
  for (const edit of edits) {
    switch (edit.kind) {
      case "stmts":
        for (const node of edit.nodes) stmts.set(node, edit.by);
        break;
      case "item":
        removedItems.add(edit.node);
        break;
      case "tag":
        removedTags.add(edit.tag);
        break;
      case "expr":
        exprs.set(edit.node, edit.by);
        break;
      default:
        unreachable(edit, "edit");
    }
  }
  // What replaces a node is a part of it or a small new node, so the replacement ends.
  const ofStmt = (node: Stmt): readonly Stmt[] => stmts.get(node)?.flatMap(ofStmt) ?? [{ ...node, parts: node.parts.map(ofPart) }];
  const ofExpr = (node: Expr): Expr => {
    const by = exprs.get(node);
    return by === undefined ? { ...node, parts: node.parts.map(ofPart) } : ofExpr(by);
  };
  const ofPart = (part: Part): Part => {
    if (typeof part === "string") return part;
    switch (part.kind) {
      case "expr":
        return ofExpr(part);
      case "block":
        return { ...part, stmts: part.stmts.flatMap(ofStmt) };
      case "list":
        return { ...part, items: part.items.filter((item) => !removedItems.has(item) && (item.tag === null || !removedTags.has(item.tag))).map((item) => ({ ...item, parts: item.parts.map(ofPart) })) };
      case "variant":
        return part;
      default:
        return unreachable(part, "part");
    }
  };
  const left = program.stmts.flatMap(ofStmt);
  const starts = left.map((node) => print(node));
  // The guest and the interpreter call each case function, so one that is removed is not called.
  const cases = program.cases.filter((name) => starts.some((start) => start.startsWith(`export function ${name}(`)));
  return { ...program, stmts: left, cases, simplest: new Map([...program.simplest].map(([ty, node]) => [ty, { ...node, parts: node.parts.map(ofPart) }])) };
}

/** The nodes below the parts, each before the nodes inside it. */
interface Visitor {
  readonly block?: (stmts: readonly Stmt[]) => void;
  readonly expr?: (node: Expr, isTop: boolean) => void;
  readonly item?: (node: Item) => void;
}

/** `isTop`: the parts are those of a statement. `lambdas`: also enters blocks. */
function visit(parts: readonly Part[], visitor: Visitor, { isTop = false, blocks = true }: { readonly isTop?: boolean; readonly blocks?: boolean } = {}): void {
  for (const part of parts) {
    if (typeof part === "string") continue;
    switch (part.kind) {
      case "expr":
        visitor.expr?.(part, isTop);
        visit(part.parts, visitor, { blocks });
        break;
      case "list":
        for (const item of part.items) {
          visitor.item?.(item);
          visit(item.parts, visitor, { blocks });
        }
        break;
      case "block":
        if (!blocks) break;
        visitor.block?.(part.stmts);
        for (const node of part.stmts) visit(node.parts, visitor, { isTop: true });
        break;
      case "variant":
        break;
      default:
        unreachable(part, "part");
    }
  }
}

/** Visits the module, whose statements are a block too. */
function visitProgram({ stmts }: Program, visitor: Visitor): void {
  visitor.block?.(stmts);
  for (const node of stmts) visit(node.parts, visitor, { isTop: true });
}

/** Removes every declaration of the module that no case function needs, in one step. */
function* unusedDeclarations({ stmts, cases }: Program): Generator<Edit> {
  const texts = stmts.map((node) => print(node));
  // The name of a declaration is the first word after its keyword; the import has none of them.
  const names = texts.map((source) => /^(?:interface|type|const|let|function|class|export function) (\w+)/.exec(source)?.[1] ?? null);
  const needed = new Set<number>();
  const open = names.flatMap((name, i) => (name !== null && cases.includes(name) ? [i] : []));
  for (let i = open.pop(); i !== undefined; i = open.pop()) {
    if (needed.has(i)) continue;
    needed.add(i);
    for (const word of (texts[i] ?? "").match(/\w+/g) ?? []) {
      const at = names.indexOf(word);
      if (at >= 0) open.push(at);
    }
  }
  const nodes = stmts.filter((_, i) => names[i] !== null && !needed.has(i));
  if (nodes.length > 0) yield { kind: "stmts", nodes, by: [] };
}

/** Removes runs of statements: a whole block, half of it, down to one statement. */
function runsOfStatements(program: Program): Iterable<Edit> {
  const out: Edit[] = [];
  const add = (stmts: readonly Stmt[]): void => {
    for (let size = stmts.length; size >= 1; size = Math.floor(size / 2)) {
      // From the end, where a statement is less likely to be used.
      for (let end = stmts.length; end > 0; end -= size) out.push({ kind: "stmts", nodes: stmts.slice(Math.max(0, end - size), end), by: [] });
    }
  };
  visitProgram(program, { block: add });
  return out;
}

/** Puts the statements of an inner block, or one expression, in the place of the statement around it. */
function innerStatements(program: Program): Iterable<Edit> {
  const out: Edit[] = [];
  const add = (stmts: readonly Stmt[]): void => {
    for (const node of stmts) {
      const replace = (by: readonly Stmt[]): void => void out.push({ kind: "stmts", nodes: [node], by });
      visit(node.parts, { block: replace }, { isTop: true });
      visit(
        node.parts,
        {
          // A name or a literal as a statement shows nothing.
          expr(inner, isTop) {
            if (inner.parts.length > 2 && (!isTop || node.parts.length > 2)) replace([{ kind: "stmt", parts: [inner, ";"] }]);
          },
        },
        { isTop: true, blocks: false },
      );
    }
  };
  visitProgram(program, { block: add });
  return out;
}

function tags(program: Program): Iterable<Edit> {
  const found = new Set<string>();
  visitProgram(program, { item: ({ tag }) => void (tag !== null && found.add(tag)) });
  return [...found].map((tag) => ({ kind: "tag", tag }));
}

function items(program: Program): Iterable<Edit> {
  const out: Edit[] = [];
  visitProgram(program, { item: (node) => void (node.tag === null && out.push({ kind: "item", node })) });
  return out;
}

/** An expression becomes the simplest one of its type, or a part of it that has the type. */
function simplerExpressions(program: Program): Iterable<Edit> {
  const out: Edit[] = [];
  visitProgram(program, {
    expr(node) {
      const simple = program.simplest.get(node.ty);
      if (simple !== undefined && print(simple) !== print(node)) out.push({ kind: "expr", node, by: simple });
      // The names of a body are not in scope outside of it.
      visit(node.parts, { expr: (inner) => void (inner.ty === node.ty && out.push({ kind: "expr", node, by: inner })) }, { blocks: false });
    },
  });
  return out;
}
