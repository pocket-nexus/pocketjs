// Texts of numbers in the grammar of JSON, most of them where the rounding to a double is close.

import type { Choices } from "./coll-keys.ts";

const word = (random: Choices): number => random.below(2 ** 32);

/** A finite double of any sign and magnitude. */
export function anyDouble(random: Choices): number {
  const view = new DataView(new ArrayBuffer(8));
  for (;;) {
    view.setUint32(0, word(random));
    view.setUint32(4, word(random));
    // One in eight is near the ends of the range, where the exponents change their meaning.
    if (random.below(8) === 0) {
      const exponent = random.pick([0, 1, 2, 2045, 2046, 1023, 1023 + 52, 1023 + 53]);
      view.setUint32(0, (view.getUint32(0) & 0x800fffff | exponent << 20) >>> 0);
    }
    const value = view.getFloat64(0);
    if (Number.isFinite(value)) return value;
  }
}

/** `numerator * 2^two` in decimal digits without rounding. */
export function exact(numerator: bigint, two: number): string {
  return two >= 0 ? String(numerator << BigInt(two)) : `${numerator * 5n ** BigInt(-two)}e${two}`;
}

/** The exact point halfway between the magnitude of a double and the next one. */
export function halfway(value: number): string {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Math.abs(value));
  const bits = view.getBigUint64(0), exponent = Number(bits >> 52n);
  const mantissa = bits & (1n << 52n) - 1n | (exponent > 0 ? 1n << 52n : 0n);
  return exact(2n * mantissa + 1n, Math.max(exponent, 1) - 1076);
}

function digits(random: Choices, count: number): string {
  let out = "";
  while (out.length < count) out += String(random.below(1e9)).padStart(9, "0");
  return out.slice(0, count);
}

/** `digits * 10^exponent` as one of the ways to write it. */
export function written(random: Choices, whole: string, exponent: number): string {
  let text = whole.replace(/^0+(?=.)/, "");
  const form = random.below(4);
  if (form > 0) {
    // The point moves into the digits or before them.
    const cut = form === 1 ? 1 : random.below(text.length + 4) - 3;
    exponent += text.length - cut;
    text = cut > 0 ? `${text.slice(0, cut)}.${text.slice(cut)}` : `0.${"0".repeat(-cut)}${text}`;
    if (text.endsWith(".")) text += "0".repeat(1 + random.below(3));
  }
  if (random.chance(10)) text += text.includes(".") ? "0".repeat(1 + random.below(30)) : `.${"0".repeat(1 + random.below(30))}`;
  if (exponent !== 0 && Math.abs(exponent) < 25 && random.chance(50)) {
    // The exponent as zeros in the digits.
    if (exponent > 0 && text !== "0" && !text.includes(".")) { text += "0".repeat(exponent); exponent = 0; }
    else if (exponent < 0 && /^\d\./.test(text)) { text = `0.${"0".repeat(-exponent - 1)}${text.replace(".", "")}`; exponent = 0; }
  }
  if (exponent === 0 && random.chance(80)) return text;
  const sign = exponent < 0 ? "-" : random.pick(["", "+"]);
  return `${text}${random.pick(["e", "E"])}${sign}${random.chance(10) ? "00" : ""}${Math.abs(exponent)}`;
}

/** Splits the texts of `exact` and `toExponential` into digits and an exponent. */
function parts(text: string): readonly [string, number] {
  const [mantissa = "", exponent = "0"] = text.split("e");
  const [whole = "", fraction = ""] = mantissa.split(".");
  return [whole + fraction, Number(exponent) - fraction.length];
}

/** A halfway point, a prefix of its digits, or a neighbour of it at a later digit. */
function nearHalf(random: Choices, text: string): string {
  let [all, exponent] = parts(text);
  const keep = (count: number): void => {
    exponent += all.length - count;
    all = all.slice(0, count);
  };
  switch (random.below(5)) {
    case 0: break;
    case 1:
      if (all.length > 17) keep(17 + random.below(Math.min(all.length, 800) - 16));
      break;
    case 2: {
      if (all.length > 17 && random.chance(50)) keep(17 + random.below(Math.min(all.length, 800) - 16));
      const step = random.pick([1n, -1n]);
      all = String(BigInt(all) + step);
      break;
    }
    case 3: {
      const zeros = random.pick([0, 1, 5, 20, 100]);
      all += `${"0".repeat(zeros)}1`;
      exponent -= zeros + 1;
      break;
    }
    default: {
      // About 768 digits, where the digits that decide end.
      const longer = all.padEnd(760 + random.below(20), "0") + random.pick(["", "1", "0001", "9"]);
      exponent -= longer.length - all.length;
      all = longer;
    }
  }
  return written(random, all, exponent);
}

/** A whole number of any declared type, or a neighbour closer than the doubles are. */
function nearWhole(random: Choices): string {
  const limit = random.pick([2 ** 7, 2 ** 8, 2 ** 15, 2 ** 16, 2 ** 31, 2 ** 32, 2 ** 52, 2 ** 53, 2 ** 53, 2 ** 64, 1, 100]);
  const whole = BigInt(random.chance(60) ? limit : random.below(2 ** 32) * 2 ** random.below(22)) + BigInt(random.below(7) - 3);
  const value = whole < 0n ? 0n : whole;
  switch (random.below(6)) {
    case 0: return String(value);
    case 1: {
      const size = value === 0n ? 0 : value.toString(2).length;
      // The halfway point beside the whole number: (value * 2^places + 1) / 2^places.
      const places = Math.max(1, 54 - size + random.below(3) - 1);
      const numerator = (value << BigInt(places)) + random.pick([1n, -1n]);
      return numerator < 0n ? "0" : nearHalf(random, exact(numerator, -places));
    }
    case 2: return `${value}.${"0".repeat(random.below(25))}${1 + random.below(9)}`;
    case 3: return `${value}.${"9".repeat(1 + random.below(25))}`;
    case 4: return written(random, String(value), random.below(5) - 2);
    default: return written(random, `${value}${"0".repeat(random.below(30))}`, -random.below(30));
  }
}

/** The magnitudes at which a text rounds to zero or to infinity, in digits without rounding. */
const ENDS: readonly [string, ...string[]] = [
  halfway(0), halfway(5e-324), halfway(2.225073858507201e-308), halfway(2.2250738585072014e-308),
  halfway(Number.MAX_VALUE), exact(1n, 1024), exact(1n, -1074), exact(1n, -1076),
];

/** `hard` is the list of `hardest`. */
export function numberText(random: Choices, hard: readonly [string, ...string[]]): string {
  const text = magnitude(random, hard);
  return random.chance(25) ? `-${text}` : text;
}

function magnitude(random: Choices, hard: readonly [string, ...string[]]): string {
  switch (random.below(12)) {
    case 0: return JSON.stringify(Math.abs(anyDouble(random)));
    case 1: return Math.abs(anyDouble(random)).toPrecision(1 + random.below(21));
    case 2: return Math.abs(anyDouble(random)).toExponential(14 + random.below(7));
    case 3: case 4: return nearHalf(random, halfway(anyDouble(random)));
    case 5: return nearHalf(random, random.pick(ENDS));
    case 6: {
      const [all, exponent] = parts(random.pick(hard));
      return written(random, all, exponent);
    }
    case 7: return written(random, digits(random, 1 + random.below(25)), random.below(700) - 360);
    case 8: return written(random, digits(random, 15 + random.below(780)), -random.below(1200));
    case 9: case 10: return nearWhole(random);
    default: return random.pick([
      "0", "0.0", "0e0", "0E+5", "0.000e-999999999999", "1e999999999999999", "1e-999999999999999", "0e99999999999", "1e309", "1e308", "1.8e308",
      "1e-323", "1e-324", "3e-324", "2e-324", "9e-400", "123456789012345678901234567890", "1e2", "1.0", "10e-1", "1e-0", "1e+00",
    ]);
  }
}
