// Chains of operations: a result is an operand of the operations after it, so a text reaches them
// in the storage that its history gives it.

import { unreachable } from "../../../microts/compiler/support/assert.ts";
import { Choices } from "./coll-keys.ts";
import { OPS, run } from "./txt-ops.ts";
import type { Op } from "./txt-ops.ts";
import { encode, encodeOperand, number, register, text } from "./txt-row.ts";
import type { Value } from "./txt-row.ts";

const REGISTERS = 4;
export const STEPS = 20;
/** A longer text stays out of the registers, except for a few turns of a chain. */
const SHORT = 40;
const LONGEST = 3000;

const ASCII = ["a", "b", "c", "A", "Z", " ", ",", "$", "&", "`", "'", "0", "7", ".", "-", "e", "x", "\t", "1"] as const;
/** Halves and pairs, the neighbours of the halves in the order of units, white space, and letters whose case depends on others. */
const WIDE = [
  "\u{1f600}", "\u{1f601}", "\ud83d", "\ud83d", "\ude00", "\ude00", "\ud800", "\udfff", "\u{10000}", "\u{10ffff}", "\ud7ff", "\ue000", "\ufffd", "\uffff", "\u4e2d", "\u6587",
  "\u3000", "\u00a0", "\ufeff", "\u0085", "\u00e9", "\u00df", "\u0130", "\u03a3", "\u03a3", "\u03c3", "\u03b1", "\u0301", "\u0345", "\u00b7", "\u01c6", "\ufb03", "\u{10400}", "\u{10428}", "\u212a",
] as const;

function freshText(random: Choices, max: number): string {
  const wide = random.pick([0, 0, 30, 70]);
  return Array.from({ length: random.below(max + 1) }, () => random.pick(random.chance(wide) ? WIDE : ASCII)).join("");
}

/** Mostly about the ends of the text. */
function index(random: Choices, length: number): number {
  switch (random.below(12)) {
    case 0: return random.pick([-2147483648, 2147483647, NaN, Infinity, -Infinity, 4294967297]);
    case 1: return random.below(length + 2) - 0.5;
    case 2: return -random.below(length + 3);
    default: return random.below(length + 3);
  }
}

/** The numbers of an operation whose first text is `a`. */
function numbers(random: Choices, op: Op, a: string): number[] {
  switch (op) {
    case "at": case "charAt": case "charCodeAt": case "codePointAt": case "index": return [index(random, a.length)];
    case "slice": case "substring": return [index(random, a.length), index(random, a.length)];
    case "indexOf": case "lastIndexOf": case "includes": case "startsWith": case "endsWith": return [index(random, a.length)];
    case "padStart": case "padEnd": return [random.below(a.length + 12) - random.pick([2, 2, 1.5])];
    case "repeat": return [random.pick([0, 1, 2, 3, 0, 1, 2, 3, 2.5, -0.5, NaN])];
    case "grow": return [random.below(random.pick([4, 4, 300]))];
    case "parseInt": return [random.pick([0, 0, 1, 2, 10, 16, 36, 37])];
    case "format": case "append": case "line": return [random.pick([0, -1, 42, 1.5, -0, NaN, 1e21, 0.1, 123456789])];
    case "fromCharCode": case "fromCodePoint": return [random.pick([random.below(0x80), random.below(0x10000), 0xd800 + random.below(0x800), random.below(0x110000), -1 - random.below(9)])];
    case "toFixed": return [random.below(100000) / random.pick([1, 8, 10, 1000]), random.below(6)];
    case "toRadix": return [random.below(1 << 30) - (1 << 29), 2 + random.below(35)];
    case "digits": return [random.pick([random.below(1000), -random.below(1 << 30), random.below(1000000) / 1000, random.below(1000) * 1e-9, random.below(1000) * 1e30])];
    case "length": case "toUpperCase": case "toLowerCase": case "trim": case "trimStart": case "trimEnd": case "chars": case "codePoints": case "codePointCount": case "utf8":
    case "parseFloat": case "number": case "order": case "split": case "concat": case "replace": case "replaceAll": case "join": return [];
    default: return unreachable(op);
  }
}

/** A part of `a`, which is found in it, or another text. */
function related(random: Choices, a: string): string {
  const from = random.below(a.length + 1);
  return random.chance(60) ? a.slice(from, from + random.below(4)) : freshText(random, 3);
}

const REPLACEMENT_PARTS = ["$", "$$", "$&", "$`", "$'", "$1", "$<a>", "x", "\ud83d", "\ude00", "\u4e2d"] as const;

function pickOp(random: Choices): Op {
  const group = random.below(20);
  if (group === 0) return random.pick(OPS.none);
  if (group < 10) return random.pick(OPS.one);
  return group < 17 ? random.pick(OPS.two) : random.pick(OPS.three);
}

/** The texts of the operands that are not in a register. */
function otherTexts(random: Choices, op: Op, a: string): string[] {
  const others = OPS.two.some((name) => name === op) ? 1 : OPS.three.some((name) => name === op) ? 2 : 0;
  if (others === 2 && op !== "join") return [related(random, a), Array.from({ length: random.below(4) }, () => random.pick(REPLACEMENT_PARTS)).join("")];
  return Array.from({ length: others }, () => related(random, a));
}

/** The lines of one chain: the first texts, and one line for each step. */
export function chain(seed: number): string[] {
  const random = new Choices(seed);
  const registers = Array.from({ length: REGISTERS }, () => freshText(random, 9));
  const lines = [["start", ...registers.map((value) => encodeOperand(text(value)))].join("\t")];
  for (let step = 0; step < STEPS; step++) {
    const op = pickOp(random), first = random.below(REGISTERS), a = registers[first] ?? "";
    const isNone = OPS.none.some((name) => name === op);
    const texts = isNone ? [] : [a, ...otherTexts(random, op, a)];
    const operands: Value[] = texts.map((value, at) => at === 0 ? register(first) : text(value));
    if (texts.length > 1 && random.chance(40)) {
      const other = random.below(REGISTERS);
      texts[1] = registers[other] ?? "";
      operands[1] = register(other);
    }
    // The product of a long text and an empty pattern has the square of its length.
    if (op === "replaceAll" && a.length > SHORT) continue;
    const values = numbers(random, op, a), [x = "", b = "", c = ""] = texts, [i = 0, j = 0] = values;
    const result = run(op, x, b, c, i, j);
    let target = "";
    if (result.kind === "text" && result.text.length <= (random.chance(30) ? LONGEST : SHORT)) {
      // An append mostly goes to the register it reads, where the storage can grow in place.
      const to = op === "append" && random.chance(80) ? first : random.below(REGISTERS);
      registers[to] = result.text;
      target = `>${to}`;
    }
    lines.push([op + target, ...operands.map(encodeOperand), ...values.map((value) => encode(number(value))), encode(result)].join("\t"));
  }
  return lines;
}
