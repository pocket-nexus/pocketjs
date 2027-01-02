// Generates patterns, damages them, and generates texts that come close to matching.

import type { Matcher } from "../../../microts/compiler/regexp/matcher.ts";

/** An integer in `0 .. bound-1`. */
export type Draw = (bound: number) => number;

export function pick<T>(draw: Draw, from: readonly T[]): T {
  const item = from[draw(from.length)];
  if (item === undefined) throw new Error("nothing to pick from");
  return item;
}

const TEXT_CHARS = ["a", "b", "c", "a", "b", "A", "B", "1", " ", "-", "_", ",", "\n", "\r", "\u2028", "é", "É", "k", "K", "\u212a", "s", "ſ", "ß", "中", "😀", "😁", "𐐀", "𐐨", "\u00a0", "ǆ", "ǅ", "Σ", "σ", "ς", "İ", "ı", "i"];
const LITERALS = ["a", "b", "c", "A", "1", " ", "a", "b", "-", ",", "_", "é", "k", "s", "ß", "σ", "😀", "𐐀", "\\.", "\\/", "\\n", "\\t", "\\x41", "\\u0061", "\\u00e9", "\\ud83d", "\\ude00", "[\\udc00-\\udfff]"];

/** Options of one generated pattern. */
export interface Shape {
  readonly flags: string;
  /** Holes, lookbehind and references: what only the table form matches. */
  readonly everything: boolean;
}

export function drawFlags(draw: Draw): string {
  const some = (letter: string, outOf: number): string => (draw(outOf) === 0 ? letter : "");
  return some("i", 3) + some("m", 4) + some("s", 4) + pick(draw, ["", "", "u", "v"]);
}

export class PatternGenerator {
  private readonly draw: Draw;
  private readonly shape: Shape;
  private groups = 0;

  constructor(draw: Draw, shape: Shape) {
    this.draw = draw;
    this.shape = shape;
  }

  pattern(): string {
    this.groups = 0;
    return this.draw(3) === 0 ? this.everydayShape() : this.choice(3);
  }

  /** Anchors, and runs of classes split by single characters: what people write. */
  private everydayShape(): string {
    let text = this.draw(2) === 0 ? "^" : "";
    for (let parts = 1 + this.draw(4); parts > 0; parts--) {
      let part = this.draw(2) === 0 ? this.charClass() : this.literal();
      if (this.draw(2) === 0) part += this.quantifier();
      if (this.draw(3) === 0) part = this.openGroup() + part + (this.draw(3) === 0 ? this.literal() : "") + ")" + (this.draw(3) === 0 ? this.quantifier() : "");
      if (this.draw(6) === 0) part = `(?:${part}|${this.literal()}${this.literal()})${this.draw(2) === 0 ? this.quantifier() : ""}`;
      text += part;
    }
    return text + (this.draw(2) === 0 ? "$" : "");
  }

  private choice(depth: number): string {
    let text = this.sequence(depth);
    while (this.draw(4) === 0) text += `|${this.sequence(depth)}`;
    return text;
  }

  private sequence(depth: number): string {
    let text = "";
    for (let items = this.draw(4) + (this.draw(8) === 0 ? 0 : 1); items > 0; items--) text += this.term(depth);
    return text;
  }

  private term(depth: number): string {
    if (this.draw(14) === 0) return pick(this.draw, ["^", "$", "\\b", "\\B"]);
    if (depth > 0 && this.draw(12) === 0) return this.look(depth);
    const atom = this.atom(depth);
    return this.draw(5) < 2 ? atom + this.quantifier() : atom;
  }

  private look(depth: number): string {
    const openings = this.shape.everything ? ["(?=", "(?!", "(?<=", "(?<!"] : ["(?=", "(?!"];
    const opening = pick(this.draw, openings);
    const text = `${opening}${this.choice(depth - 1)})`;
    const repeated = opening.length === 3 && !/[uv]/.test(this.shape.flags) && this.draw(8) === 0;
    return repeated ? text + this.quantifier() : text;
  }

  private atom(depth: number): string {
    const kind = this.draw(depth > 0 ? 18 : 9);
    if (kind < 6) return this.literal();
    if (kind < 9) return this.charClass();
    if (kind < 13) return `${this.openGroup()}${this.choice(depth - 1)})`;
    if (kind < 16) return `(?:${this.choice(depth - 1)})`;
    if (kind === 16) return `${pick(this.draw, ["(?i:", "(?-i:", "(?s:", "(?m:", "(?i-s:", "(?-m:"])}${this.choice(depth - 1)})`;
    if (!this.shape.everything || this.groups === 0) return this.literal();
    const index = 1 + this.draw(this.groups);
    return `\\${index}${this.draw(2) === 0 ? "(?:)" : ""}`;
  }

  private openGroup(): string {
    this.groups++;
    return this.draw(5) === 0 ? `(?<n${this.groups}>` : "(";
  }

  private literal(): string {
    return pick(this.draw, this.draw(3) === 0 ? LITERALS : LITERALS.slice(0, 10)).replace(/^-$/, this.shape.flags.includes("v") ? "," : "-");
  }

  private quantifier(): string {
    return pick(this.draw, ["*", "+", "?", "*", "+", "{2}", "{1,2}", "{0,2}", "{2,}", "{0,1}", "{1,3}", "{3}", "{0}", "{1}"]) + (this.draw(4) === 0 ? "?" : "");
  }

  private charClass(): string {
    const points = /[uv]/.test(this.shape.flags);
    const sets = this.shape.flags.includes("v");
    if (this.draw(3) === 0) return pick(this.draw, ["\\d", "\\D", "\\s", "\\S", "\\w", "\\W", ".", ".", "[^]", "[]"]);
    if (points && this.draw(5) === 0) return pick(this.draw, ["\\p{Lu}", "\\P{Lu}", "\\p{L}", "\\p{ASCII}", "\\P{L}", "\\p{Script=Greek}"]);
    if (sets && this.draw(3) === 0) return pick(this.draw, ["[\\w--[a-c]]", "[[a-z]&&[^b]]", "[\\p{L}--\\p{Lu}]", "[[\\w\\s]&&\\S]", "[[^a]--[A-Z]]", "[\\q{a|b}1]", "[[a-c&&b]\\d]", "[\\d[[a-c]&&b]]", "[\\d[a&&[a-c]]]", "[[^\\w]--[A-Z]]"]);
    const items = ["a", "b", "a-c", "A-Z", "\\s", "\\w", "\\W", "é", "1-3", "\\n", "😀", "k", "ß", "\\d", "\\S", "𐐀", "à-ÿ", "\\-", "\\ud83d", "ς"];
    if (points) items.push("\\u{1F600}-\\u{1F610}", "\\u{10400}");
    let text = this.draw(3) === 0 ? "[^" : "[";
    for (let count = 1 + this.draw(3); count > 0; count--) text += pick(this.draw, items);
    return `${text}]`;
  }
}

const SYNTAX_PIECES = ["(", ")", "[", "]", "{", "}", "*", "+", "?", "|", "^", "$", ".", "\\", "-", "&", "&&", "--", ":", "=", "!", "<", ">", ",", "0", "1", "2", "9", "a", "b", "c", "d", "k", "p", "P", "q", "u", "x", "(?", "(?:", "(?<", "(?<a>", "\\k<a>", "{1}", "{2,1}", "\\u{", "\\c", "\\u", "\\x4", "\\p{L}", "\\p{", "\\q{a|bc}", "[^", "\\0", "\\10", "\\377", "\\8", "/", "_", "\ud83d", "\ude00", "é", "\n", "\\B", "\\b", "i", "-i:", "#", "~~", "%"];

/** One edit: a piece of syntax inserted or put in place of a unit, a unit removed, doubled, or swapped with its neighbour. */
export function damage(draw: Draw, text: string): string {
  const at = draw(text.length + 1);
  switch (draw(6)) {
    case 0:
      return text.slice(0, at) + text.slice(at + 1);
    case 1:
      return text.slice(0, at) + text.slice(at, at + 1) + text.slice(at);
    case 2:
      return text.slice(0, at) + text.slice(at + 1, at + 2) + text.slice(at, at + 1) + text.slice(at + 2);
    case 3:
      return text.slice(0, at) + pick(draw, SYNTAX_PIECES) + text.slice(at + 1);
    default:
      return text.slice(0, at) + pick(draw, SYNTAX_PIECES) + text.slice(at);
  }
}

/** A text of random pieces of syntax. */
export function drawSyntaxSoup(draw: Draw): string {
  let text = "";
  for (let pieces = 1 + draw(7); pieces > 0; pieces--) text += pick(draw, SYNTAX_PIECES);
  return text;
}

/** A text the matcher can match when its assertions hold, with up to a few edits, or a random one. */
export function drawText(draw: Draw, matcher: Matcher, maxLength: number): string {
  if (draw(3) === 0) return Array.from({ length: draw(10) }, () => pick(draw, TEXT_CHARS)).join("").slice(0, maxLength).toWellFormed();
  const chars = [...sample(draw, matcher, maxLength)];
  if (draw(3) === 0) chars.splice(draw(chars.length + 1), draw(2), pick(draw, TEXT_CHARS));
  if (draw(4) === 0) chars.splice(draw(chars.length + 1), 1);
  if (draw(4) === 0) chars.unshift(...sample(draw, matcher, maxLength));
  if (draw(4) === 0) chars.push(pick(draw, TEXT_CHARS));
  // A half that is alone would be cut by the limit, or was drawn from a class of halves.
  return chars.join("").slice(0, maxLength).toWellFormed();
}

function sample(draw: Draw, node: Matcher, room: number): string {
  switch (node.kind) {
    case "set": {
      if (node.set.length === 0) return "";
      const range = 2 * draw(node.set.length / 2);
      const first = node.set[range] ?? 0;
      const last = Math.min(node.set[range + 1] ?? 0, first + (draw(4) === 0 ? 0xffff : 0x7f));
      return String.fromCodePoint(first + draw(last - first + 1));
    }
    case "sequence":
      return node.items.reduce((text, item) => (text.length < room ? text + sample(draw, item, room - text.length) : text), "");
    case "choice":
      return sample(draw, pick(draw, node.arms), room);
    case "group":
      return sample(draw, node.body, room);
    case "repeat": {
      let text = "";
      for (let count = Math.min(node.max, node.min + draw(4)); count > 0 && text.length < room; count--) text += sample(draw, node.body, room - text.length);
      return text;
    }
    case "look":
      return node.negated || node.behind || draw(2) === 0 ? "" : sample(draw, node.body, room);
    default:
      return "";
  }
}
