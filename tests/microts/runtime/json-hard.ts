// The decimals of up to 19 digits closest to a point halfway between two doubles, for every
// exponent, and the decimals that the literature on reading doubles lists.

/** Vern Paxson, "A Program for Testing IEEE Decimal-Binary Conversion", tables 3 and 4, and texts that stopped or misled published parsers. */
const LISTED: readonly string[] = (
  "5e-20 69e267 999e-27 7861e-34 75569e-254 928609e-261 9210917e80 84863171e114 653777767e273 5232604057e-298 27235667517e-109 " +
  "653532977297e-123 3142213164987e-294 46202199371337e-72 231010996856685e-73 9324754620109615e212 78459735791271921e49 " +
  "272104041512242479e200 6802601037806061975e198 20505426358836677347e-221 836168422905420598437e-234 4891559871276714924261e222 " +
  "9e-265 85e-37 623e100 3571e263 81661e153 920657e-23 4603285e-24 87575437e-309 245540327e122 6138508175e120 83356057653e193 " +
  "619534293513e124 2335141086879e218 36167929443327e-159 609610927149051e-255 3743626360493413e-165 94080055902682397e-242 " +
  "899810892172646163e283 7120190517612959703e120 25188282901709339043e-252 308984926168550152811e-52 6372891218502368041059e64 " +
  "22250738585072011e-324 22250738585072012e-324 22250738585072014e-324 6929495644600919e0 3708e-3 1448997445238699e0 " +
  "9007199254740993e0 90071992547409930000000000000001e-16 9223372036854775807e0 9214843084008499e0 30078505129381147446200e0 " +
  "1777820000000000000001e0 500000000000000166533453693773481063544750213623046875e-54 1090544144181609348835077142190e0 " +
  "1e23 8e-324 67e14 985e15 7693e-42 9355e-298 179769313486231580793e289 17976931348623158079e289 2e-324 3e-324"
).split(" ");

const TEN19 = 10n ** 19n;
const bitLength = (value: bigint): number => value.toString(2).length;
const up = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;
const mod = (a: bigint, b: bigint): bigint => ((a % b) + b) % b;

/** The smallest `t >= 0` with `low <= a * t mod m <= high`, for `0 <= low <= high < m`. */
export function firstInRange(a: bigint, m: bigint, low: bigint, high: bigint): bigint | undefined {
  if (low === 0n) return 0n;
  a %= m;
  if (a === 0n) return undefined;
  const turns = up(low, a);
  if (turns * a <= high) return turns;
  // No multiple of `a` is in the range, so the range modulo `a` does not wrap.
  const wraps = firstInRange(m % a, a, mod(-high, a), mod(-low, a));
  return wraps === undefined ? undefined : up(low + m * wraps, a);
}

/** The number from `from` below 10^19 and below the next power of two of the result whose product with `10^ten` is closest to a halfway point. */
export function closest(from: bigint, ten: number): bigint | undefined {
  const up10 = ten >= 0 ? 10n ** BigInt(ten) : 1n, down10 = ten < 0 ? 10n ** BigInt(-ten) : 1n;
  // The value is 2^(size - 1)..2^(size + 1), and one unit here is half a unit of the double's last place.
  const size = bitLength(from * up10) - bitLength(down10);
  const unit = Math.max(size - 54, -1075);
  const a = unit < 0 ? up10 << BigInt(-unit) : up10, b = unit > 0 ? down10 << BigInt(unit) : down10;
  const room = TEN19 - from < from ? TEN19 - from : from;
  let best: bigint | undefined;
  // An odd multiple of the unit is halfway: `w * a mod 2b` near b.
  for (let bits = 40n; bits < 80n; bits += 1n) {
    const radius = b >> bits, shift = (from * a) % (2n * b);
    const low = mod(b - radius - shift, 2n * b), high = mod(b + radius - shift, 2n * b);
    const found = low <= high ? firstInRange(a, 2n * b, low, high) : 0n;
    if (found === undefined || found >= room) break;
    best = from + found;
  }
  return best;
}

/** Three decimals per exponent and the listed ones. The search takes about a second, so a caller keeps the result. */
export function hardest(): readonly [string, ...string[]] {
  const found: string[] = [];
  for (let ten = -342; ten <= 308; ten++) {
    for (const from of [10n ** 16n, 10n ** 18n + 7n, 4n * 10n ** 18n]) {
      const w = closest(from, ten);
      if (w !== undefined) found.push(`${w}e${ten}`);
    }
  }
  return ["5e-20", ...LISTED, ...found];
}
