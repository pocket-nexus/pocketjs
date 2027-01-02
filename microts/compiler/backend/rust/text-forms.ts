// Every form a text has in the output. No other file of the emitter writes a text type, a
// literal of a text, a method or an operator on one, or a pattern that names one: it asks
// for what it means, and the form is decided here.
//
// A text is owned (`Text`) or lent (`Str`). The functions of the runtime crate that are about
// texts take a `Str`, and so do the parameters of the program that are read and not kept. An
// operand of a generic function is a reference to a value, and a text stands there as `&Text`
// or as a reference to a `Str`.
//
// The functions of the first part make nodes of the syntax tree, which the shaping of a body
// moves and joins without a look at their Rust. `spelled` writes the Rust when the tree is
// printed.

import { unreachable } from "../../support/assert.ts";
import type { Expr, Item, MatchArm, Pattern, RefExpr, TextExpr, TextPosition, Type } from "./ast.ts";
import { arg, arm, binary, block, call, deref, lit, method, pat, path, ref, stmt, tuple, ty as rust } from "./build.ts";
import { fn, fnParam, implTrait, self } from "./build-item.ts";
import { isCallOf, isPath, mapItem, mapParts, type Mapper, variableOf } from "./rust-walk.ts";

/** What the output names of the runtime crate for its texts. */
const CRATE = {
  owned: "microts::Text",
  lent: "microts::Str",
  cap: "microts::Cap",
  literal: "microts::lit",
  lend: "microts::lend",
  lendCapped: "microts::lend_cap",
  /** A text as the UTF-8 a host reads, and back. */
  toUtf8: "microts::utf8",
  fromUtf8: "microts::from_utf8",
  copy: "microts::Text::from",
  empty: "microts::Text::new",
  append: "microts::text::append",
  display: "microts::text::JsDisplay",
  /** UTF-8 that is no text of the program: the output of the test harness. */
  utf8: "microts::String",
} as const;

// ---------------------------------------------------------------- types

export const ownedType: Type = rust.path(CRATE.owned);

/** Without a name the lifetime is the one Rust infers. */
export function lentType(lifetime: string | null): Type {
  return rust.path(CRATE.lent, arg.lifetime(lifetime ?? "_"));
}

/** A text in the variable itself, of at most `capacity` units. */
export function cappedType(capacity: Expr): Type {
  return rust.path(CRATE.cap, arg.constant(capacity));
}

export const emptyCapped: Expr = call(`${CRATE.cap}::new`);

export function isOwnedType(type: Type): boolean {
  return type.kind === "path" && isPath({ kind: "path", path: type.path }, ...CRATE.owned.split("::"));
}

export function isLentType(type: Type): boolean {
  return type.kind === "path" && isPath({ kind: "path", path: type.path }, ...CRATE.lent.split("::"));
}

// ---------------------------------------------------------------- texts the program knows

/**
 * The text the runtime crate holds for a text of the program: it stores UTF-8, which has no
 * form for half of a surrogate pair. U+FFFD stands for one, as in the texts a running program
 * makes. Two texts of the program with one stored text are equal in the output.
 */
export function storedText(text: string): string {
  return text.toWellFormed();
}

/** A text of the program in a position. `text` has its UTF-16 units. */
export function literal(text: string, as: TextPosition): TextExpr {
  return { kind: "text", text: storedText(text), as };
}

/** The text of an owned literal. */
export function ownedLiteral(expr: Expr): string | null {
  return expr.kind === "text" && expr.as === "owned" ? expr.text : null;
}

/** A static holds no `Text`: the crate allocates one when it is made. */
export function staticText(text: string): { readonly type: Type; readonly value: Expr } {
  return { type: lentType("static"), value: literal(text, "lent") };
}
/** A static of a text holds a `Str`. */
export const STATIC_IS_LENT = true;

/** A text inside the value of a static. Null where it cannot be built at compile time. */
export function textInStatic(text: string): Expr | null {
  return text === "" ? literal(text, "owned") : null;
}

// ---------------------------------------------------------------- owned, lent and given

/** The text at a place of the type `Text`, lent. */
export function lentText(place: Expr): Expr {
  return { kind: "ref", mutable: false, expr: place, gives: "text" };
}

/** The text at a place of the type `Cap`, lent. */
export function lentCapped(place: Expr): Expr {
  return { kind: "ref", mutable: false, expr: place, gives: "capped" };
}

/** A lent text as the operand of a generic function. */
export function givenText(str: Expr): Expr {
  if (str.kind === "text") return literal(str.text, "given");
  // The function looks at the owned text itself.
  if (str.kind === "ref" && str.gives === "text") return ref(str.expr);
  return { kind: "ref", mutable: false, expr: str, gives: "str" };
}

/** What `givenText` was made of. Of any other reference it lends the text it leads to. */
export function strOf(given: Expr): Expr {
  if (given.kind === "text") return literal(given.text, "lent");
  if (given.kind !== "ref") return lentText(deref(given));
  return given.gives === "str" ? given.expr : lentText(given.expr);
}

/** A new text with the content of a lent one. The caller has the reason for the copy. */
export function copiedText(str: Expr): Expr {
  return str.kind === "text" ? literal(str.text, "owned") : call(CRATE.copy, str);
}

/** The lent text that an expression copies. */
export function sourceOfCopy(expr: Expr): Expr | null {
  return isCallOf(expr, CRATE.copy) ? (expr.args[0] ?? null) : null;
}

/** The function makes a text of a text and does nothing else. */
export function isTextCopy(callee: Expr): boolean {
  return isPath(callee, ...CRATE.copy.split("::"));
}

/** The pattern of an arm that takes one of these texts of the program. `tested` is a name the function does not have. */
export function textPattern(texts: readonly string[], tested: string): Pattern {
  return { kind: "text", texts: texts.map(storedText), tested };
}

// ---------------------------------------------------------------- the host

/** A lent text as an argument of the host, and as the message of a stop. */
export function hostArgument(str: Expr): Expr {
  return str.kind === "text" ? literal(str.text, "host") : call(CRATE.toUtf8, str);
}

/** The text that a host function returns as a `String` of Rust. */
export function hostResult(value: Expr): Expr {
  return call(CRATE.fromUtf8, value);
}

/** The form of an operation on a text that has become known. */
export function onKnownText(expr: Expr): Expr | null {
  const [str] = expr.kind === "call" ? expr.args : [];
  if (str?.kind !== "text") return null;
  return isCallOf(expr, CRATE.toUtf8) ? hostArgument(str) : isCallOf(expr, CRATE.copy) ? copiedText(str) : null;
}

/** The buffer the test harness writes canonical texts to. */
export const utf8Buffer: Type = rust.path(CRATE.utf8);

/** Adds text to such a buffer. */
export function pushedUtf8(out: Expr, text: string): Expr {
  return [...text].length === 1 ? method(out, "push", lit.char(text)) : method(out, "push_str", literal(text, "harness"));
}

// ---------------------------------------------------------------- the text of a value

/**
 * The implementation of the trait that gives the text of a value, for a type of the program:
 * the text of the one value it holds, or those of several with a comma between two of them.
 */
export function displayItem(owner: Type, how: { readonly as: Expr } | { readonly joined: readonly Expr[] }): Item {
  const out = path("out");
  const writer = (...writes: readonly Expr[]) => fn("fmt_js", [fnParam("out", rust.refMut(ownedType))], block(writes.map(stmt)), { self: self.ref });
  if ("as" in how) {
    return implTrait(CRATE.display, owner, [
      writer(call(`${CRATE.display}::fmt_js`, how.as, out)),
      fn("reserve_hint", [], block([], call(`${CRATE.display}::reserve_hint`, how.as)), { self: self.ref, ret: rust.usize }),
    ]);
  }
  const comma = call(CRATE.append, out, tuple(literal(",", "given")));
  return implTrait(CRATE.display, owner, [writer(...how.joined.flatMap((elem, i) => [...(i === 0 ? [] : [comma]), call(`${CRATE.display}::fmt_element`, elem, out)]))]);
}

// ---------------------------------------------------------------- the Rust of the nodes

/** The tree with the Rust of each node that stands for a text. */
export function spelled(expr: Expr): Expr {
  const map: Mapper = (each) => {
    if (each.kind !== "binary") return inRust(mapParts(each, map));
    // A long run of one operator is as deep as it is long on its left side: a loop walks that side.
    const run: Extract<Expr, { readonly kind: "binary" }>[] = [];
    let first: Expr = each;
    for (; first.kind === "binary"; first = first.left) run.push(first);
    let left = map(first);
    for (const node of run.reverse()) {
      const right = map(node.right);
      left = left === node.left && right === node.right ? node : { ...node, left, right };
    }
    return left;
  };
  return map(expr);
}

export function spelledItem(item: Item): Item {
  return mapItem(item, spelled);
}

function inRust(expr: Expr): Expr {
  switch (expr.kind) {
    case "text":
      return literalInRust(expr);
    case "ref":
      return referenceInRust(expr);
    case "match":
      return expr.arms.some(({ pat: { kind } }) => kind === "text") ? { ...expr, arms: expr.arms.map(compared) } : expr;
    // No other node stands for a text.
    default:
      return expr;
  }
}

function referenceInRust(expr: RefExpr): Expr {
  switch (expr.gives) {
    case "value":
      return expr;
    case "text":
      return call(CRATE.lend, referenceTo(expr.expr));
    case "capped":
      return call(CRATE.lendCapped, referenceTo(expr.expr));
    case "str":
      return givenInRust(expr.expr);
    default:
      return unreachable(expr.gives, "reference");
  }
}

function literalInRust({ text, as }: TextExpr): Expr {
  const str = lit.str(text);
  switch (as) {
    case "owned":
      return text === "" ? call(CRATE.empty) : ownedFrom(str);
    case "lent":
      return call(CRATE.literal, str);
    case "given":
      return givenInRust(call(CRATE.literal, str));
    case "host":
      return hostLiteral(str);
    case "harness":
      return str;
    default:
      return unreachable(as, "text position");
  }
}

/** A new text with the content of a literal of Rust. */
const ownedFrom = (str: Expr): Expr => call(CRATE.copy, str);

/** The operand of a generic function that stands for a `Str`: it is a reference itself. */
const givenInRust = (str: Expr): Expr => str;

/** A host reads UTF-8, as a literal of Rust is. */
const hostLiteral = (str: Expr): Expr => str;

const equalTexts = (a: Expr, b: Expr): Expr => binary(a, "==", b);

/** A variable that holds a reference to the place is one. */
function referenceTo(place: Expr): Expr {
  return place.kind === "unary" && place.op === "*" && variableOf(place.expr) !== null ? place.expr : ref(place);
}

/**
 * A `Str` has no patterns. The arms are tested in their order, as the cases of a `switch` are:
 * each one takes the text if it is equal to one of those the arm names.
 */
function compared(each: MatchArm): MatchArm {
  if (each.pat.kind !== "text") return each;
  const { tested, texts } = each.pat;
  const [first, ...rest] = texts.map((text) => equalTexts(path(tested), call(CRATE.literal, lit.str(text))));
  return first === undefined ? each : arm(pat.bind(tested), each.body, rest.reduce((any, test) => binary(any, "||", test), first));
}
