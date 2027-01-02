import { assert, bug, unreachable } from "../../support/assert.ts";
import type { Block, Cond, Expr, ExprOf, IfExpr, MacroArg, MacroCall, MatchArm, Stmt } from "./ast.ts";
import { bracedLines, concat, type Doc, filledList, group, line, list, nest, sequence, softline } from "./doc.ts";
import { literalText } from "./literals.ts";
import { binaryPrec, exprPrec, isBlockLike, leadingExpr, leftOperand, Prec, tighterThan } from "./precedence.ts";
import { itemDoc } from "./print-item.ts";
import { patternDoc, patternNoAltDoc } from "./print-pattern.ts";
import { angleArgsDoc, identText, lifetimeDefText, pathDoc, returnDoc, typeDoc } from "./print-type.ts";

/** What the surroundings of an expression forbid at its top level. Parentheses lift both. */
interface Context {
  /** A `{` after the expression opens a body, so a struct literal cannot appear. */
  readonly noStruct: boolean;
  /** `<` or `<<` follows, which after a cast would open the generics of its type. */
  readonly beforeLess: boolean;
}

const FREE: Context = { noStruct: false, beforeLess: false };
const BEFORE_BODY: Context = { noStruct: true, beforeLess: false };

/** An expression in a position that accepts any expression. */
export function exprDoc(expr: Expr): Doc {
  return operandDoc(expr, Prec.lowest, FREE);
}

/** An expression as an operand that must bind at least as strongly as `min`. */
function operandDoc(expr: Expr, min: Prec, context: Context): Doc {
  const prec = exprPrec(expr);
  const needsParens =
    prec < min ||
    (context.noStruct && (expr.kind === "struct" || prec === Prec.lowest)) ||
    (context.beforeLess && expr.kind === "cast");
  return needsParens ? parens(bareDoc(expr, FREE)) : bareDoc(expr, context);
}

/** The operand that `expr` starts with. */
function leftOperandDoc(expr: Expr, context: Context): Doc {
  const left = leftOperand(expr);
  assert(left !== null, "the expression starts with an operand");
  return left.parens ? parens(bareDoc(left.expr, FREE)) : operandDoc(left.expr, Prec.lowest, context);
}

function bareDoc(expr: Expr, context: Context): Doc {
  const left: Context = { noStruct: context.noStruct, beforeLess: false };
  switch (expr.kind) {
    case "lit":
      return literalText(expr.lit);
    case "text":
      return bug("a text reaches the printer without its form in Rust", { pass: "emit-rust" });
    case "path":
      return pathDoc(expr.path, "value");
    case "unary": {
      // `--x` is valid, and rustc warns about it.
      const doubled = expr.op === "-" && expr.expr.kind === "unary" && expr.expr.op === "-";
      return concat(expr.op, doubled ? parens(exprDoc(expr.expr)) : operandDoc(expr.expr, Prec.unary, context));
    }
    case "ref":
      return concat(expr.mutable ? "&mut " : "&", operandDoc(expr.expr, Prec.unary, context));
    case "binary":
      return binaryDoc(expr, context);
    case "assign":
      return concat(
        leftOperandDoc(expr, left),
        ` ${expr.op} `,
        // Assignment associates to the right, and nothing can follow its value.
        operandDoc(expr.value, Prec.lowest, left),
      );
    case "cast":
      return concat(leftOperandDoc(expr, left), " as ", typeDoc(expr.ty));
    case "range":
      return rangeDoc(expr, left);
    case "field":
    case "tupleField":
    case "index":
    case "methodCall":
    case "try":
      return chainDoc(expr, left);
    case "call":
      return concat(leftOperandDoc(expr, left), argsDoc(expr.args));
    case "macro":
      return macroDoc(expr);
    case "struct": {
      const fields: Doc[] = expr.fields.map(({ name, value }) =>
        isShorthand(name, value) ? identText(name) : concat(identText(name), ": ", exprDoc(value)),
      );
      if (expr.base !== null) fields.push(concat("..", baseDoc(expr.base)));
      const body = list("{", fields, "}", { padded: true, trailingComma: expr.base === null });
      return concat(pathDoc(expr.path, "value"), " ", body);
    }
    case "tuple": {
      const only = expr.elems[0];
      if (only !== undefined && expr.elems.length === 1) return concat("(", exprDoc(only), ",)");
      return list("(", expr.elems.map(exprDoc), ")");
    }
    case "array":
      return elementsDoc("[", expr.elems, "]");
    case "repeat":
      return concat("[", exprDoc(expr.value), "; ", exprDoc(expr.len), "]");
    case "block":
      return concat(labelText(expr.label), bracesDoc(expr));
    case "unsafe":
      return concat("unsafe ", bodyDoc(expr.block));
    case "if":
      return ifDoc(expr);
    case "match":
      return concat(
        "match ",
        operandDoc(expr.scrutinee, Prec.lowest, BEFORE_BODY),
        " ",
        bracedLines(expr.arms.map(armDoc)),
      );
    case "loop":
      return concat(labelText(expr.label), "loop ", bodyDoc(expr.body));
    case "while":
      return concat(labelText(expr.label), "while ", condDoc(expr.cond), " ", bodyDoc(expr.body));
    case "for":
      return concat(
        labelText(expr.label),
        "for ",
        patternDoc(expr.pat),
        " in ",
        operandDoc(expr.iter, Prec.lowest, BEFORE_BODY),
        " ",
        bodyDoc(expr.body),
      );
    case "break":
      return breakDoc(expr);
    case "continue":
      return expr.label === null ? "continue" : `continue ${lifetimeDefText(expr.label)}`;
    case "return":
      return expr.value === null ? "return" : concat("return ", exprDoc(expr.value));
    case "closure": {
      assert(
        expr.ret === null || (expr.body.kind === "block" && expr.body.label === null),
        "a closure with a return type has an unlabelled block as its body",
      );
      const params = expr.params.map(({ pat, ty }) =>
        ty === null ? patternNoAltDoc(pat) : concat(patternNoAltDoc(pat), ": ", typeDoc(ty)),
      );
      return concat(expr.move ? "move " : "", list("|", params, "|"), returnDoc(expr.ret), " ", exprDoc(expr.body));
    }
    default:
      return unreachable(expr, "expression");
  }
}

// ---------------------------------------------------------------- operators

/** A run of operators of one level is one group: `a + b - c` breaks before every operator. */
function binaryDoc(expr: ExprOf<"binary">, context: Context): Doc {
  const prec = binaryPrec(expr.op);
  const associative = prec !== Prec.compare;
  const links: ExprOf<"binary">[] = [expr];
  let first = expr;
  while (associative && first.left.kind === "binary" && binaryPrec(first.left.op) === prec) {
    first = first.left;
    links.push(first);
  }
  links.reverse();

  const beforeOperator = (index: number): Context => {
    const next = links[index];
    if (next === undefined) return context;
    return { noStruct: context.noStruct, beforeLess: next.op === "<" || next.op === "<<" };
  };
  const tighter = tighterThan(prec);
  const head = leftOperandDoc(first, beforeOperator(0));
  const tail = links.map((link, i) =>
    concat(line, link.op, " ", operandDoc(link.right, tighter, beforeOperator(i + 1))),
  );
  // Outside the group: a head that spans lines does not force breaks after it.
  return concat(head, group(nest(sequence(tail))));
}

function rangeDoc(expr: ExprOf<"range">, left: Context): Doc {
  assert(!expr.inclusive || expr.hi !== null, "an inclusive range has an upper bound");
  const lo = expr.lo === null ? "" : leftOperandDoc(expr, left);
  return concat(lo, expr.inclusive ? "..=" : "..", expr.hi === null ? "" : upperBoundDoc(expr.hi, left));
}

function upperBoundDoc(hi: Expr, context: Context): Doc {
  const leading = leadingExpr(hi);
  // Before a body, `a..{` is an open range followed by the body.
  const opensBrace = context.noStruct && leading.kind === "block" && leading.label === null;
  return opensBrace ? parens(exprDoc(hi)) : operandDoc(hi, Prec.or, context);
}

/** The value after the `..` of a struct literal. One that starts with `..` would make `....`. */
function baseDoc(base: Expr): Doc {
  const leading = leadingExpr(base);
  return leading.kind === "range" && leading.lo === null ? parens(exprDoc(base)) : exprDoc(base);
}

// ---------------------------------------------------------------- postfix chains

type ChainLink = ExprOf<"field" | "tupleField" | "index" | "methodCall" | "try">;

/** Field accesses, calls and indexing; two or more method calls may break one per line. */
function chainDoc(expr: ChainLink, context: Context): Doc {
  const links: ChainLink[] = [expr];
  let first = expr;
  for (let left = receiverOf(first); isLink(left); left = receiverOf(first)) {
    first = left;
    links.push(first);
  }
  links.reverse();

  const head = leftOperandDoc(first, context);
  const firstCall = links.findIndex((link) => link.kind === "methodCall");
  const calls = links.filter((link) => link.kind === "methodCall").length;
  if (calls < 2) return concat(head, sequence(links.map(linkDoc)));

  const tail = links.slice(firstCall).flatMap((link) =>
    link.kind === "methodCall" ? [softline, linkDoc(link)] : [linkDoc(link)],
  );
  return concat(head, sequence(links.slice(0, firstCall).map(linkDoc)), group(nest(sequence(tail))));
}

function isLink(expr: Expr): expr is ChainLink {
  const { kind } = expr;
  return kind === "field" || kind === "tupleField" || kind === "index" || kind === "methodCall" || kind === "try";
}

function receiverOf(link: ChainLink): Expr {
  switch (link.kind) {
    case "field":
    case "tupleField":
    case "index":
      return link.object;
    case "methodCall":
      return link.receiver;
    case "try":
      return link.expr;
    default:
      return unreachable(link, "postfix expression");
  }
}

function linkDoc(link: ChainLink): Doc {
  switch (link.kind) {
    case "field":
      return `.${identText(link.name)}`;
    case "tupleField":
      assert(Number.isSafeInteger(link.index) && link.index >= 0, "a tuple field is a non-negative integer");
      return `.${link.index}`;
    case "index":
      return concat("[", exprDoc(link.index), "]");
    case "methodCall": {
      const typeArgs = link.typeArgs.length === 0 ? "" : concat("::", angleArgsDoc(link.typeArgs));
      return concat(`.${identText(link.name)}`, typeArgs, argsDoc(link.args));
    }
    case "try":
      return "?";
    default:
      return unreachable(link, "postfix expression");
  }
}

// ---------------------------------------------------------------- lists and macros

function argsDoc(args: readonly Expr[]): Doc {
  return list("(", args.map(exprDoc), ")");
}

/** Tables of literals put as many elements on a line as fit. */
function elementsDoc(open: string, elems: readonly Expr[], close: string): Doc {
  const texts: string[] = [];
  for (const elem of elems) {
    const text = constantText(elem);
    if (text === null) return list(open, elems.map(exprDoc), close);
    texts.push(text);
  }
  return texts.length === 0 ? open + close : filledList(open, texts, close);
}

/** The text of a literal or negated literal. */
function constantText(expr: Expr): string | null {
  if (expr.kind === "lit") return literalText(expr.lit);
  if (expr.kind === "unary" && expr.op === "-" && expr.expr.kind === "lit") return `-${literalText(expr.expr.lit)}`;
  return null;
}

export function macroDoc(call: MacroCall): Doc {
  const path = concat(pathDoc(call.path, "value"), "!");
  const [open, close] = macroDelimiters(call);
  const { body } = call;
  switch (body.kind) {
    case "repeat":
      return concat(path, open, exprDoc(body.value), "; ", exprDoc(body.len), close);
    case "args": {
      const exprs: Expr[] = [];
      for (const arg of body.args) if (arg.kind === "expr") exprs.push(arg.expr);
      const padded = call.delimiter === "brace";
      if (!padded && exprs.length === body.args.length) return concat(path, elementsDoc(open, exprs, close));
      return concat(path, list(open, body.args.map(macroArgDoc), close, { padded }));
    }
    default:
      return unreachable(body, "macro body");
  }
}

function macroDelimiters(call: MacroCall): readonly [string, string] {
  switch (call.delimiter) {
    case "paren":
      return ["(", ")"];
    case "bracket":
      return ["[", "]"];
    case "brace":
      return [" {", "}"];
    default:
      return unreachable(call.delimiter, "macro delimiter");
  }
}

function macroArgDoc(arg: MacroArg): Doc {
  switch (arg.kind) {
    case "expr":
      return exprDoc(arg.expr);
    case "type":
      return typeDoc(arg.ty);
    case "pat":
      return concat(patternDoc(arg.pat), guardDoc(arg.guard));
    default:
      return unreachable(arg, "macro argument");
  }
}

function isShorthand(name: string, value: Expr): boolean {
  if (value.kind !== "path") return false;
  const { qself, global, segments } = value.path;
  const [only] = segments;
  return qself === null && !global && segments.length === 1 && only?.name === name && only.args === null;
}

// ---------------------------------------------------------------- control flow

function condDoc(cond: Cond): Doc {
  if (cond.kind !== "letCond") return operandDoc(cond, Prec.lowest, BEFORE_BODY);
  // `&&` after the scrutinee of a `let` would continue the condition, not the scrutinee.
  return concat("let ", patternDoc(cond.pat), " = ", operandDoc(cond.expr, Prec.compare, BEFORE_BODY));
}

function ifDoc(expr: IfExpr): Doc {
  const { then, orElse } = expr;
  const head = concat("if ", condDoc(expr.cond), " ");
  if (orElse === null) return concat(head, bodyDoc(then));
  if (orElse.kind === "if") return concat(head, bodyDoc(then), " else ", ifDoc(orElse));
  const thenValue = onlyTail(then);
  const elseValue = onlyTail(orElse);
  // A choice between two values is an operand: it stays on one line when it fits.
  if (thenValue !== null && elseValue !== null) {
    const value = (tail: Expr): Doc => concat("{", nest(line, exprDoc(tail)), line, "}");
    return group(head, value(thenValue), " else ", value(elseValue));
  }
  return concat(head, bodyDoc(then), " else ", bodyDoc(orElse));
}

function onlyTail(block: Block): Expr | null {
  return block.label === null && block.stmts.length === 0 ? block.tail : null;
}

function armDoc(arm: MatchArm): Doc {
  const comma = arm.body.kind === "block" && arm.body.label === null ? "" : ",";
  return concat(patternDoc(arm.pat), guardDoc(arm.guard), " => ", exprDoc(arm.body), comma);
}

function guardDoc(guard: Expr | null): Doc {
  return guard === null ? "" : concat(" if ", exprDoc(guard));
}

function breakDoc(expr: ExprOf<"break">): Doc {
  const head = expr.label === null ? "break" : `break ${lifetimeDefText(expr.label)}`;
  if (expr.value === null) return head;
  const leading = leadingExpr(expr.value);
  // `break 'a: loop {}` would read `'a` as the label of the break.
  const labelled = acceptsLabel(leading) && leading.label !== null;
  // `break 'a loop {}` is valid, and rustc warns that it resembles the former.
  const confusing = expr.label !== null && acceptsLabel(expr.value);
  return concat(head, " ", labelled || confusing ? parens(exprDoc(expr.value)) : exprDoc(expr.value));
}

function acceptsLabel(expr: Expr): expr is ExprOf<"block" | "loop" | "while" | "for"> {
  const { kind } = expr;
  return kind === "block" || kind === "loop" || kind === "while" || kind === "for";
}

function labelText(label: string | null): string {
  return label === null ? "" : `${lifetimeDefText(label)}: `;
}

// ---------------------------------------------------------------- blocks and statements

/** The body of a function or of a control-flow construct, where a label is not allowed. */
export function bodyDoc(block: Block): Doc {
  assert(block.label === null, "a body block has no label");
  return bracesDoc(block);
}

function bracesDoc(block: Block): Doc {
  const lines = block.stmts.map(stmtDoc);
  if (block.tail !== null) lines.push(exprDoc(block.tail));
  return bracedLines(lines);
}

export function stmtDoc(stmt: Stmt): Doc {
  switch (stmt.kind) {
    case "let":
      return concat(
        "let ",
        patternNoAltDoc(stmt.pat),
        stmt.ty === null ? "" : concat(": ", typeDoc(stmt.ty)),
        stmt.init === null ? "" : concat(" = ", exprDoc(stmt.init)),
        ";",
      );
    case "letElse":
      return concat("let ", patternNoAltDoc(stmt.pat), " = ", beforeElseDoc(stmt.init), " else ", bodyDoc(stmt.orElse), ";");
    case "expr":
      assert(stmt.semi || isBlockLike(stmt.expr), "an expression statement without `;` is block-like");
      return concat(exprDoc(stmt.expr), stmt.semi ? ";" : "");
    case "item":
      return itemDoc(stmt.item);
    case "empty":
      return ";";
    default:
      return unreachable(stmt, "statement");
  }
}

/** The value of a `let … else`, which may neither end in `}` nor be a lazy operator. */
function beforeElseDoc(init: Expr): Doc {
  return endsOpen(init) ? exprDoc(init) : parens(exprDoc(init));
}

function endsOpen(expr: Expr): boolean {
  if (expr.kind === "unary" || expr.kind === "ref") return endsOpen(expr.expr);
  return expr.kind === "lit" || expr.kind === "path" || exprPrec(expr) === Prec.postfix;
}

function parens(doc: Doc): Doc {
  return concat("(", doc, ")");
}
