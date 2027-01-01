// The readers of numbers. Decimal literals go through the engine, which rounds them
// correctly. An integer in a radix is read as a bigint and rounded once: the engine's
// parseInt and Number may lose digits above 2^53 in a radix other than 10.

/** The value of a digit character in the radixes up to 36; 36 for any other character. */
function digitValue(char: string): number {
  const unit = char.charCodeAt(0);
  if (unit >= 0x30 && unit <= 0x39) return unit - 0x30;
  const letter = unit | 0x20;
  return char.length === 1 && unit < 0x80 && letter >= 0x61 && letter <= 0x7a ? letter - 0x61 + 10 : 36;
}

/** The double nearest to the integer the leading digits write; NaN without digits. */
function digitsPrefix(text: string, radix: number): number {
  let value = 0n;
  let count = 0;
  for (const char of text) {
    const digit = digitValue(char);
    if (digit >= radix) break;
    value = value * BigInt(radix) + BigInt(digit);
    count += 1;
  }
  return count === 0 ? Number.NaN : Number(value);
}

function splitSign(text: string): { readonly negative: boolean; readonly rest: string } {
  const signed = text.startsWith("-") || text.startsWith("+");
  return { negative: text.startsWith("-"), rest: signed ? text.slice(1) : text };
}

function hasPrefix(text: string, letter: string): boolean {
  return text.startsWith(`0${letter}`) || text.startsWith(`0${letter.toUpperCase()}`);
}

/** `parseInt(text, radix)`. The radix 0 stands for an absent one. */
export function parseIntPrefix(text: string, radix: number): number {
  const { negative, rest } = splitSign(text.trimStart());
  const hex = (radix === 0 || radix === 16) && hasPrefix(rest, "x");
  const base = radix === 0 ? (hex ? 16 : 10) : radix;
  if (base < 2 || base > 36) return Number.NaN;
  const value = digitsPrefix(hex ? rest.slice(2) : rest, base);
  return negative ? -value : value;
}

/** `parseFloat(text)`. */
export function parseFloatPrefix(text: string): number {
  return Number.parseFloat(text);
}

const RADIX_PREFIXES: readonly (readonly [letter: string, radix: number])[] = [["x", 16], ["o", 8], ["b", 2]];

/** `Number(text)`: the whole text is one literal, or white space. */
export function parseNumber(text: string): number {
  const literal = text.trim();
  for (const [letter, radix] of RADIX_PREFIXES) {
    if (!hasPrefix(literal, letter)) continue;
    const digits = literal.slice(2);
    return [...digits].every((char) => digitValue(char) < radix) ? digitsPrefix(digits, radix) : Number.NaN;
  }
  return Number(literal);
}
