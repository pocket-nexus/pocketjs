// The input grids of the differential fixtures.

/** A deterministic sequence of 64-bit words (splitmix64). */
export function words(seed: bigint, count: number): bigint[] {
  const mask = (1n << 64n) - 1n;
  let state = seed;
  return Array.from({ length: count }, () => {
    state = (state + 0x9e3779b97f4a7c15n) & mask;
    let z = state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & mask;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & mask;
    return z ^ (z >> 31n);
  });
}

export function doubleFromBits(bits: bigint): number {
  const view = new DataView(new ArrayBuffer(8));
  view.setBigUint64(0, bits);
  return view.getFloat64(0);
}

export function floatFromBits(bits: number): number {
  const view = new DataView(new ArrayBuffer(4));
  view.setUint32(0, bits);
  return view.getFloat32(0);
}

const unique = (values: readonly number[]): number[] => {
  const seen: number[] = [];
  for (const value of values) if (!seen.some((other) => Object.is(other, value))) seen.push(value);
  return seen;
};
const withNegatives = (values: readonly number[]): number[] => unique(values.flatMap((value) => [value, -value]));

/** Doubles at the edges of rounding, of formatting and of the integer ranges. */
export const DOUBLES: readonly number[] = withNegatives([
  0, 1, 2, 3, 7, 10, 100, 123, 1000, 1e6,
  0.1, 0.2, 0.3, 0.25, 0.75, 1 / 3, 2 / 3, 0.5, 1.5, 2.5, 3.5, 1.1, 1.25, 99.995, 123456789.125,
  // Neighbours of a half.
  0.49999999999999994, 0.5000000000000001, 1.4999999999999998, 2.4999999999999996,
  // toFixed: decimal halves that are not binary halves, and real binary halves.
  1.005, 1.045, 2.675, 8.345, 1.45, 10.235, 0.000001, 0.0000005, 0.125, 0.375, 1000000000000000128,
  // Exponent thresholds of Number::toString.
  1e-6, 1.5e-6, 9.999999e-7, 1e-7, 1.5e-7, 1e20, 123456789012345680000, 999999999999999900000, 1e21, 1.5e21, 1e22, 1e100,
  // Integer ranges.
  127, 128, 255, 256, 32767, 32768, 65535, 65536, 8388607.5, 8388608, 16777215, 16777216, 16777217,
  2147483646.5, 2147483647, 2147483647.5, 2147483648, 2147483648.5, 2147483649, 4294967295, 4294967296,
  4503599627370495.5, 4503599627370496, 4503599627370497, 9007199254740991, 9007199254740992, 9007199254740994,
  9223372036854775807, 18446744073709551615,
  // Limits of the type.
  Number.MIN_VALUE, 1e-320, 2.225073858507201e-308, 2.2250738585072014e-308, Number.EPSILON, Number.MAX_VALUE,
  Math.PI, Math.E, Math.LN2, Infinity,
]).concat(NaN);

export const RANDOM_DOUBLES: readonly number[] = words(1n, 80).map((bits, i) =>
  // Three of four have an exponent near zero, where applications compute.
  i % 4 === 0 ? doubleFromBits(bits) : doubleFromBits((bits & ~(0x7ffn << 52n)) | (BigInt(1023 - 24 + Number((bits >> 52n) % 64n)) << 52n)));

export const FLOATS: readonly number[] = withNegatives([
  0, 1, 2, 3, 10, 100, 0.1, 0.2, 0.3, 1 / 3, 0.5, 1.5, 2.5, 0.25, 1.1, 1.005, 2.675, 99.995, 123456.79,
  0.49999997, 0.50000006, 1.4999999, 8388606.5, 8388607.5, 8388608, 8388609, 16777215, 16777216,
  // Halfway between two shortest texts of eight digits.
  2894550.25, 375230.625, 1648.40625, 2894550.75,
  2147483520, 2147483648, 4294967296, 1e-6, 1e-7, 1e20, 1e21, 1e22,
  1.401298464324817e-45, 1.1754942106924411e-38, 1.1754943508222875e-38, 1.1920928955078125e-7, 3.4028234663852886e38,
  Math.PI, Math.E, Infinity,
].map(Math.fround)).concat(NaN);

export const RANDOM_FLOATS: readonly number[] = words(2n, 48).map((bits, i) => {
  const word = Number(bits & 0xffffffffn);
  return i % 4 === 0 ? floatFromBits(word) : floatFromBits(((word & ~(0xff << 23)) | ((127 - 12 + Number((bits >> 32n) % 32n)) << 23)) >>> 0);
});

/** Operands of the two-argument float functions. */
export const PAIR_DOUBLES: readonly number[] = withNegatives([
  0, 1, 2, 0.5, 3, 0.1, 1023, 9007199254740991, 1e154, 5e-324, Number.MAX_VALUE, Infinity,
]).concat(NaN);

export const TEXTS: readonly string[] = [
  "",
  "a",
  "abcabc",
  "Hello, World",
  "h\u00e9llo \u00df",
  // A combining mark is a character of its own.
  "e\u0301a\u0301",
  "\u{1f600}",
  "a\u{1f600}b\u{1f600}",
  "\u{1f600}\u{1f601}\u{1f600}",
  // One grapheme of five code points.
  "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}",
  "\u65e5\u672c\u8a9e\u65e5",
  "\ufffdx\uffff\ue000",
  "  \tpad\n ",
  "$&x$",
];

export const INDICES: readonly number[] = [-2147483648, -100, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 7, 100, 2147483647];
export const RANGE_INDICES: readonly number[] = [-2147483648, -4, -2, -1, 0, 1, 2, 3, 5, 2147483647];

/** Each character of JavaScript's white space, characters Rust or Unicode counts as white space, and near misses. */
export const SPACES: readonly string[] = [
  "\t", "\n", "\v", "\f", "\r", " ", "\u0085", "\u00a0", "\u1680", "\u180e", "\u2000", "\u2005", "\u200a", "\u200b", "\u200d",
  "\u2028", "\u2029", "\u202f", "\u205f", "\u2060", "\u3000", "\ufeff", "\u001c", "\u0008", "\u0000",
];
