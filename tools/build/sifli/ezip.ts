// tools/build/sifli/ezip.ts — compress pixels into the EZIP stream that the
// decompressor of SF32LB52x, 56x, 57x and 58x expands into memory or streams
// into an EPIC layer. tools/build/sifli/epic.ts is the intended caller.
//
// Stream (big-endian, offsets from its first byte):
//   header 20 B   u32 total bytes, u8 color type, u8 depth, u16 window,
//                 u16 width, u16 height, u32 0, u16 rows per block = min(32,
//                 height), u16 block count n
//   n x u32       offset of each block
//   code table    the header of a deflate block with dynamic codes (RFC 1951,
//                 3.2.7) without BFINAL and BTYPE; every block uses it
//   n blocks      BFINAL, BTYPE = 2, then deflate symbols up to end-of-block
//   u32           Adler-32 of the filtered rows
// The code table and every block but the last are padded to 4 bytes. The rows
// carry a PNG filter byte and PNG-filtered bytes. A block stands alone: the row
// above its first row counts as zeros, and no match reaches an earlier block.
// Long rows carry filter 1 only, see FILTERED_ROW_BYTES.
//
// Size comes from three searches: the filter of each row, the cheapest path
// through the matches of a block, and the codes that both of them assume. All
// costs are integers, and only IEEE multiplication and division go into them,
// so the same pixels give the same bytes on every machine.

export type EzipLayout = "rgb888" | "argb8888" | "rgb565" | "argb8565";
/** Every chip decodes 2048. SF32LB57x decodes nothing else. */
export type EzipWindow = 2048 | 8192;

/** Colors are stored blue first, RGB565 as a little-endian u16, alpha last. */
const LAYOUTS: Record<EzipLayout, { readonly type: number; readonly depth: number; readonly bytes: number }> = {
  rgb888: { type: 0x42, depth: 8, bytes: 3 },
  argb8888: { type: 0x46, depth: 8, bytes: 4 },
  rgb565: { type: 0x48, depth: 16, bytes: 2 },
  argb8565: { type: 0x4c, depth: 24, bytes: 3 },
};
const HEADER_BYTES = 20;
/** The longest side of an image. */
export const EZIP_MAX_SIDE = 1024;
const BLOCK_ROWS = 32;
const FILTERS = 5;
const SUB = 1;

/**
 * The longest row, in pixel bytes, that may carry any filter. Longer rows take
 * SUB alone: the chip reports a filter error for the others and shows wrong
 * pixels. SF32LB57x buffers 1536 bytes of a row, and SF32LB52x fails at 4096.
 */
const FILTERED_ROW_BYTES: Record<EzipWindow, number> = { 2048: 1536, 8192: 4095 };

// The deflate alphabets.
const MIN_MATCH = 3;
const MAX_MATCH = 258;
const MAX_WINDOW = 8192;
const END_OF_BLOCK = 256;
const LITERAL_CODES = 286;
const DISTANCE_CODES = 26; // enough for MAX_WINDOW - 1
const MAX_CODE_LENGTH = 15;
const MAX_LENGTH_CODE_LENGTH = 7;
const LENGTH_CODE_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** Symbols of a value range: symbol per value, first value and extra bits per symbol. */
function alphabet(first: number, last: number, extraBits: readonly number[]) {
  const symbol = new Uint8Array(last + 1);
  const base = new Uint16Array(extraBits.length);
  const extra = Uint8Array.from(extraBits);
  let value = first;
  extraBits.forEach((bits, index) => {
    base[index] = value;
    symbol.fill(index, value, value + (1 << bits));
    value += 1 << bits;
  });
  return { symbol, base, extra };
}
const LENGTH = alphabet(MIN_MATCH, MAX_MATCH, Array.from({ length: 28 }, (_, i) => (i < 8 ? 0 : (i >> 2) - 1)).concat(0));
LENGTH.symbol[MAX_MATCH] = 28;
LENGTH.base[28] = MAX_MATCH;
const DISTANCE = alphabet(1, MAX_WINDOW, Array.from({ length: DISTANCE_CODES }, (_, i) => (i < 4 ? 0 : (i >> 1) - 1)));

/**
 * The match length a parse tries after this one: the last length of the symbol
 * below, which costs the same as the others of that symbol and reaches farther.
 */
const SHORTER = Uint16Array.from(LENGTH.symbol, symbol => LENGTH.base[symbol]! - 1);

// Effort: time against size.
const SAMPLE_DEPTH = 8;
const SAMPLE_ROUNDS = 2;
const SEARCH_DEPTH = 256;
const PARSE_ROUNDS = 4;
const LEAST_GAIN = 1 / 2048; // a round that saves a smaller share is the last one
const ROW_SEARCH_DEPTH = 16;
const LONG_MATCH = 32; // picking a row's filter does not search inside one
const SINGLE_FILTERS = [0, 1, 2, 4]; // average has not won a whole image, only rows

/** Bits per symbol in 1/16 bit; length and distance costs include the extra bits. */
interface Costs {
  readonly literal: Int32Array;
  readonly length: Int32Array;
  readonly distance: Int32Array;
}
const COST_ONE = 16;
const ABORT_MARGIN = 64 * COST_ONE; // a row trial this much behind the best one ends early

/** log2 in 1/16 by repeated squaring: Math.log2 differs between engines. */
function log2(value: number): number {
  let result = 0;
  for (; value >= 2; value /= 2) result += COST_ONE;
  for (let bit = COST_ONE / 2; bit >= 1; bit /= 2) {
    value *= value;
    if (value >= 2) {
      value /= 2;
      result += bit;
    }
  }
  return result;
}

/** Cost of each symbol by its frequency. No Huffman code is shorter than one bit. */
function entropy(counts: Uint32Array): Int32Array {
  const total = counts.reduce((sum, count) => sum + count, 0) || 1;
  return Int32Array.from(counts, count => Math.max(COST_ONE, log2(total / (count || 0.5))));
}

function costsOf(literals: Uint32Array, distances: Uint32Array): Costs {
  const literal = entropy(literals);
  const length = new Int32Array(MAX_MATCH + 1);
  for (let value = MIN_MATCH; value <= MAX_MATCH; value++) {
    const symbol = LENGTH.symbol[value]!;
    length[value] = literal[END_OF_BLOCK + 1 + symbol]! + COST_ONE * LENGTH.extra[symbol]!;
  }
  const distance = entropy(distances).map((cost, symbol) => cost + COST_ONE * DISTANCE.extra[symbol]!);
  return { literal, length, distance };
}

/** Costs before the first parse: literals by frequency, matches all alike. */
function firstCosts(rows: Uint8Array): Costs {
  const literals = new Uint32Array(LITERAL_CODES);
  for (const value of rows) literals[value]!++;
  literals.fill(Math.ceil(rows.length / 64), END_OF_BLOCK);
  return costsOf(literals, new Uint32Array(DISTANCE_CODES).fill(1));
}

/** The whole image under each PNG filter, filter bytes included. */
function filterImage(pixels: Uint8Array, stride: number, height: number, distance: number): Uint8Array[] {
  const images = Array.from({ length: FILTERS }, () => new Uint8Array(height * (stride + 1)));
  const [none, sub, up, average, paeth] = images as [Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array];
  let to = 0;
  for (let y = 0; y < height; y++) {
    images.forEach((image, filter) => (image[to] = filter));
    to++;
    const above = y % BLOCK_ROWS !== 0;
    for (let x = 0, at = y * stride; x < stride; x++, at++, to++) {
      const value = pixels[at]!;
      const a = x >= distance ? pixels[at - distance]! : 0;
      const b = above ? pixels[at - stride]! : 0;
      const c = above && x >= distance ? pixels[at - stride - distance]! : 0;
      const toA = Math.abs(b - c);
      const toB = Math.abs(a - c);
      const toC = Math.abs(a + b - 2 * c);
      none[to] = value;
      sub[to] = value - a;
      up[to] = value - b;
      average[to] = value - ((a + b) >> 1);
      paeth[to] = value - (toA <= toB && toA <= toC ? a : toB <= toC ? b : c);
    }
  }
  return images;
}

const HASH_BITS = 15;
const heads = new Int32Array(1 << HASH_BITS); // last position per hash of three bytes
const hashAt = (rows: Uint8Array, at: number) =>
  Math.imul(rows[at]! | (rows[at + 1]! << 8) | (rows[at + 2]! << 16), 0x9e3779b1) >>> (32 - HASH_BITS);

/**
 * Pick a filter per row: code the row under each filter against the rows
 * already picked, at the given costs, and keep the cheapest.
 */
function pickRows(images: readonly Uint8Array[], rowBytes: number, window: number, costs: Costs): Uint8Array {
  const { literal, length, distance } = costs;
  const rows = new Uint8Array(images[0]!.length);
  const previous = new Int32Array(rows.length); // position before this one in its hash chain
  const cost = new Int32Array(rowBytes + 1);
  for (let start = 0; start < rows.length; start += rowBytes) {
    const end = start + rowBytes;
    const block = start - (start % (BLOCK_ROWS * rowBytes));
    if (start === block) heads.fill(-1);
    // The last two positions of the row above hash bytes of this row.
    const from = Math.max(block, start - 2);
    const insert = (at: number) => {
      const hash = hashAt(rows, at);
      previous[at] = heads[hash]!;
      heads[hash] = at;
    };

    const price = (limit: number): number => {
      cost.fill(0x7fffffff);
      cost[0] = 0;
      let at = from;
      let resume = start;
      for (; at < end; at++) {
        if (at + MIN_MATCH <= end) insert(at);
        if (at < start) continue;
        const index = at - start;
        const base = cost[index]!;
        if (base > limit) break;
        cost[index + 1] = Math.min(cost[index + 1]!, base + literal[rows[at]!]!);
        const longest = Math.min(MAX_MATCH, end - at);
        if (longest < MIN_MATCH || at < resume) continue;
        const oldest = Math.max(block, at - window + 1);
        let best = MIN_MATCH - 1;
        for (let left = ROW_SEARCH_DEPTH, match = previous[at]!; match >= oldest && left > 0 && best < longest; left--, match = previous[match]!) {
          if (rows[match + best] !== rows[at + best]) continue;
          let size = 0;
          while (size < longest && rows[match + size] === rows[at + size]) size++;
          const reach = base + distance[DISTANCE.symbol[at - match]!]!;
          for (let take = size; take > best; take = SHORTER[take]!) {
            cost[index + take] = Math.min(cost[index + take]!, reach + length[take]!);
          }
          best = Math.max(best, size);
          if (size >= LONG_MATCH) resume = at + size;
        }
      }
      for (let undo = Math.min(at, end - MIN_MATCH); undo >= from; undo--) heads[hashAt(rows, undo)] = previous[undo]!;
      return at < end ? Infinity : cost[rowBytes]!;
    };

    let picked = 0;
    let cheapest = Infinity;
    for (let filter = 0; filter < FILTERS; filter++) {
      rows.set(images[filter]!.subarray(start, end), start);
      const total = price(cheapest + ABORT_MARGIN);
      if (total < cheapest) {
        cheapest = total;
        picked = filter;
      }
    }
    rows.set(images[picked]!.subarray(start, end), start);
    for (let at = from; at + MIN_MATCH <= end; at++) insert(at);
  }
  return rows;
}

/**
 * Position p has found[start[p]] up to found[start[p + 1]], length << 16 |
 * distance, each longer and farther than the one before. The next findMatches
 * call overwrites `found`.
 */
interface Matches {
  readonly start: Uint32Array;
  readonly found: Uint32Array;
}

const children = new Int32Array(2 * MAX_WINDOW);
let foundBuffer = new Uint32Array(1 << 16);

/**
 * Matches at every position, from one walk of up to `depth` steps. Each hash
 * heads a binary tree of earlier positions ordered by the bytes that follow
 * them. A new position becomes the root, so a walk goes from newer positions to
 * older ones, and a match counts if it is longer than all nearer ones.
 */
function findMatches(rows: Uint8Array, blockBytes: number, window: number, depth: number): Matches {
  const start = new Uint32Array(rows.length + 1);
  let count = 0;
  for (let at = 0; at < rows.length; at++) {
    const block = at - (at % blockBytes);
    if (at === block) heads.fill(-1);
    start[at] = count;
    const longest = Math.min(MAX_MATCH, block + blockBytes - at, rows.length - at);
    if (longest < MIN_MATCH) continue;
    if (count + depth > foundBuffer.length) {
      const larger = new Uint32Array(foundBuffer.length * 2);
      larger.set(foundBuffer);
      foundBuffer = larger;
    }
    const hash = hashAt(rows, at);
    const oldest = Math.max(block, at - window + 1);
    let match = heads[hash]!;
    heads[hash] = at;
    let smaller = 2 * (at % MAX_WINDOW); // where the next smaller and larger subtrees hang
    let larger = smaller + 1;
    let smallerSize = 0;
    let largerSize = 0;
    let best = MIN_MATCH - 1;
    for (let left = depth; ; left--) {
      if (match < oldest || left === 0) {
        children[smaller] = children[larger] = -1;
        break;
      }
      const pair = 2 * (match % MAX_WINDOW);
      let size = Math.min(smallerSize, largerSize);
      while (size < longest && rows[match + size] === rows[at + size]) size++;
      if (size > best) {
        best = size;
        foundBuffer[count++] = (size << 16) | (at - match);
      }
      if (size === longest) {
        children[smaller] = children[pair]!;
        children[larger] = children[pair + 1]!;
        break;
      }
      if (rows[match + size]! < rows[at + size]!) {
        children[smaller] = match;
        smaller = pair + 1;
        match = children[smaller]!;
        smallerSize = size;
      } else {
        children[larger] = match;
        larger = pair;
        match = children[larger]!;
        largerSize = size;
      }
    }
  }
  start[rows.length] = count;
  return { start, found: foundBuffer.subarray(0, count) };
}

/** Symbols in stream order: a literal, END_OF_BLOCK, or length << 16 | distance. */
interface Parse {
  readonly symbols: Uint32Array;
  readonly literals: Uint32Array;
  readonly distances: Uint32Array;
}

/** The cheapest way to code every block at the given costs. */
function parseBlocks(rows: Uint8Array, blockBytes: number, matches: Matches, costs: Costs): Parse {
  const { literal, length, distance } = costs;
  const { start, found } = matches;
  const literals = new Uint32Array(LITERAL_CODES);
  const distances = new Uint32Array(DISTANCE_CODES);
  const symbols = new Uint32Array(rows.length + Math.ceil(rows.length / blockBytes));
  const cost = new Int32Array(blockBytes + 1); // from a position to the end of its block
  const choice = new Uint32Array(blockBytes);
  let count = 0;
  for (let block = 0; block < rows.length; block += blockBytes) {
    const size = Math.min(blockBytes, rows.length - block);
    cost[size] = 0;
    for (let index = size - 1; index >= 0; index--) {
      const at = block + index;
      let best = literal[rows[at]!]! + cost[index + 1]!;
      let pick = rows[at]!;
      let nearest = 0;
      let reach = Infinity;
      const first = start[at]!;
      for (let slot = start[at + 1]! - 1; slot >= first; slot--) {
        const match = found[slot]!;
        const price = distance[DISTANCE.symbol[match & 0xffff]!]!;
        if (price <= reach) {
          reach = price;
          nearest = match & 0xffff;
        }
        const covered = slot > first ? found[slot - 1]! >>> 16 : MIN_MATCH - 1;
        for (let take = match >>> 16; take > covered; take = SHORTER[take]!) {
          const total = reach + length[take]! + cost[index + take]!;
          if (total < best) {
            best = total;
            pick = (take << 16) | nearest;
          }
        }
      }
      cost[index] = best;
      choice[index] = pick;
    }
    for (let index = 0; index < size; ) {
      const pick = choice[index]!;
      symbols[count++] = pick;
      if (pick < END_OF_BLOCK) {
        literals[pick]!++;
        index++;
      } else {
        literals[END_OF_BLOCK + 1 + LENGTH.symbol[pick >>> 16]!]!++;
        distances[DISTANCE.symbol[pick & 0xffff]!]!++;
        index += pick >>> 16;
      }
    }
    symbols[count++] = END_OF_BLOCK;
    literals[END_OF_BLOCK]!++;
  }
  return { symbols: symbols.subarray(0, count), literals, distances };
}

/**
 * Optimal code lengths up to `limit` by package-merge. At least two symbols get
 * a code, so the code is always complete.
 */
function codeLengths(counts: Uint32Array, limit: number): Uint8Array {
  const weights = Array.from(counts);
  for (let symbol = 0; weights.filter(weight => weight > 0).length < 2; symbol++) weights[symbol] ||= 1;
  const used = [...weights.keys()].filter(symbol => weights[symbol]! > 0).sort((a, b) => weights[a]! - weights[b]! || a - b);
  const isLeaf: boolean[][] = [];
  let packages: number[] = [];
  for (let level = 0; level < limit; level++) {
    const merged: number[] = [];
    const leaves: boolean[] = [];
    for (let leaf = 0, pair = 0; leaf < used.length || pair + 1 < packages.length; ) {
      const single = leaf < used.length ? weights[used[leaf]!]! : Infinity;
      const double = pair + 1 < packages.length ? packages[pair]! + packages[pair + 1]! : Infinity;
      leaves.push(single <= double);
      merged.push(Math.min(single, double));
      if (single <= double) leaf++;
      else pair += 2;
    }
    isLeaf.push(leaves);
    packages = merged;
  }
  const lengths = new Uint8Array(counts.length);
  let take = 2 * used.length - 2;
  for (const leaves of isLeaf.reverse()) {
    const singles = leaves.slice(0, take).filter(Boolean).length;
    for (let index = 0; index < singles; index++) lengths[used[index]!]!++;
    take = 2 * (take - singles);
  }
  return lengths;
}

/** Canonical codes, bit-reversed for a writer that starts at the low bit. */
function canonicalCodes(lengths: Uint8Array): Uint16Array {
  const codes = new Uint16Array(lengths.length);
  for (let length = 1, code = 0; length <= MAX_CODE_LENGTH; length++, code <<= 1) {
    lengths.forEach((value, symbol) => {
      if (value !== length) return;
      for (let bit = 0; bit < length; bit++) codes[symbol]! |= ((code >> bit) & 1) << (length - 1 - bit);
      code++;
    });
  }
  return codes;
}

/** Code lengths of the three alphabets, and `runs` as extra bits << 8 | symbol. */
interface CodeTable {
  readonly literals: Uint8Array;
  readonly distances: Uint8Array;
  readonly runs: readonly number[];
  readonly runLengths: Uint8Array;
  readonly runLengthCount: number; // entries of LENGTH_CODE_ORDER to store
}

const runExtra = (symbol: number) => (symbol === 16 ? 2 : symbol === 17 ? 3 : symbol === 18 ? 7 : 0);

function codeTable(parse: Parse): CodeTable {
  const trim = (lengths: Uint8Array, least: number) => lengths.subarray(0, Math.max(least, lengths.findLastIndex(length => length > 0) + 1));
  const literals = trim(codeLengths(parse.literals, MAX_CODE_LENGTH), END_OF_BLOCK + 1);
  const distances = trim(codeLengths(parse.distances, MAX_CODE_LENGTH), 1);
  const runs: number[] = [];
  for (const lengths of [literals, distances]) {
    for (let at = 0, end = 0; at < lengths.length; at = end) {
      const length = lengths[at]!;
      while (end < lengths.length && lengths[end] === length) end++;
      let left = end - at;
      const repeat = (symbol: number, least: number, most: number) => {
        for (; left >= least; left -= Math.min(left, most)) runs.push(((Math.min(left, most) - least) << 8) | symbol);
      };
      if (length === 0) {
        repeat(18, 11, 138);
        repeat(17, 3, 10);
      } else {
        runs.push(length);
        left--;
        repeat(16, 3, 6);
      }
      while (left-- > 0) runs.push(length);
    }
  }
  const counts = new Uint32Array(LENGTH_CODE_ORDER.length);
  for (const run of runs) counts[run & 0xff]!++;
  const runLengths = codeLengths(counts, MAX_LENGTH_CODE_LENGTH);
  const runLengthCount = Math.max(4, LENGTH_CODE_ORDER.findLastIndex(symbol => runLengths[symbol]! > 0) + 1);
  return { literals, distances, runs, runLengths, runLengthCount };
}

/** Bits of the table and all symbols, without the padding. */
function sizeOf(parse: Parse, table: CodeTable): number {
  let bits = 14 + 3 * table.runLengthCount;
  for (const run of table.runs) bits += table.runLengths[run & 0xff]! + runExtra(run & 0xff);
  table.literals.forEach((length, symbol) => {
    const extra = symbol > END_OF_BLOCK ? LENGTH.extra[symbol - END_OF_BLOCK - 1]! : 0;
    bits += parse.literals[symbol]! * (length + extra);
  });
  table.distances.forEach((length, symbol) => (bits += parse.distances[symbol]! * (length + DISTANCE.extra[symbol]!)));
  return bits;
}

interface Coded {
  readonly rows: Uint8Array;
  readonly parse: Parse;
  readonly table: CodeTable;
  readonly bits: number;
}

/** Parse again and again at the costs of the parse before; keep the smallest. */
function compress(rows: Uint8Array, blockBytes: number, window: number, depth: number, rounds: number, costs = firstCosts(rows)): Coded {
  const matches = findMatches(rows, blockBytes, window, depth);
  let best: Coded | undefined;
  for (let round = 0; round < rounds; round++) {
    const parse = parseBlocks(rows, blockBytes, matches, costs);
    const table = codeTable(parse);
    const bits = sizeOf(parse, table);
    const gain = best ? best.bits - bits : Infinity;
    if (gain > 0) best = { rows, parse, table, bits };
    if (gain < bits * LEAST_GAIN) break;
    costs = costsOf(parse.literals, parse.distances);
  }
  return best!;
}

/**
 * Up to three blocks to try the filters on: the busiest, the one at the upper
 * quartile and the median, by the bytes that differ from the pixel to the left.
 * A flat block codes alike under every filter and would hide the best one.
 */
function pickSample(sub: Uint8Array, blockBytes: number): number[] {
  const busy = Array.from({ length: Math.ceil(sub.length / blockBytes) }, (_, block) =>
    sub.subarray(block * blockBytes, (block + 1) * blockBytes).reduce((count, value) => count + (value ? 1 : 0), 0));
  const order = [...busy.keys()].sort((a, b) => busy[b]! - busy[a]! || a - b);
  // In stream order, which keeps a short last block at the end.
  return [...new Set([order[0]!, order[order.length >> 2]!, order[order.length >> 1]!])].sort((a, b) => a - b);
}

/**
 * The smallest coding found. A sample tells which filter suits the whole image.
 * That filter gives one coding and the costs for another one with a filter per
 * row.
 */
function searchFilters(images: readonly Uint8Array[], rowBytes: number, blockBytes: number, window: number): Coded {
  const sample = pickSample(images[SUB]!, blockBytes);
  const trials = SINGLE_FILTERS.map(filter => {
    const blocks = sample.map(block => images[filter]!.subarray(block * blockBytes, (block + 1) * blockBytes));
    return { filter, bits: compress(Buffer.concat(blocks), blockBytes, window, SAMPLE_DEPTH, SAMPLE_ROUNDS).bits };
  });
  const { filter } = trials.reduce((best, trial) => (trial.bits < best.bits ? trial : best));
  const single = compress(images[filter]!, blockBytes, window, SEARCH_DEPTH, PARSE_ROUNDS);
  const costs = costsOf(single.parse.literals, single.parse.distances);
  const picked = pickRows(images, rowBytes, window, costs);
  if (Buffer.compare(picked, single.rows) === 0) return single;
  const mixed = compress(picked, blockBytes, window, SEARCH_DEPTH, PARSE_ROUNDS, costs);
  return mixed.bits < single.bits ? mixed : single;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** Bits from the low end of each byte, as deflate packs them. */
class BitWriter {
  private held = 0;
  private count = 0;

  constructor(readonly bytes: Uint8Array, public length: number) {}

  /** `bits` is at most 24. */
  write(value: number, bits: number): void {
    this.held |= value << this.count;
    for (this.count += bits; this.count >= 8; this.count -= 8) {
      this.bytes[this.length++] = this.held;
      this.held >>>= 8;
    }
  }

  align(bytes: number): void {
    if (this.count > 0) this.write(0, 8 - this.count);
    while (this.length % bytes !== 0) this.length++;
  }
}

function writeTable(out: BitWriter, table: CodeTable): void {
  const { literals, distances, runs, runLengths, runLengthCount } = table;
  out.write(literals.length - 257, 5);
  out.write(distances.length - 1, 5);
  out.write(runLengthCount - 4, 4);
  for (const symbol of LENGTH_CODE_ORDER.slice(0, runLengthCount)) out.write(runLengths[symbol]!, 3);
  const codes = canonicalCodes(runLengths);
  for (const run of runs) {
    const symbol = run & 0xff;
    out.write(codes[symbol]!, runLengths[symbol]!);
    out.write(run >> 8, runExtra(symbol));
  }
}

/** Compress `pixels`, `width * height` pixels of `layout` without row padding. */
export function encodeEzip(pixels: Uint8Array, width: number, height: number, layout: EzipLayout, window: EzipWindow = 2048): Uint8Array {
  const { type, depth, bytes: pixelBytes } = LAYOUTS[layout];
  const valid = (side: number) => Number.isInteger(side) && side >= 1 && side <= EZIP_MAX_SIDE;
  if (!valid(width) || !valid(height)) throw new Error(`EZIP holds 1 to ${EZIP_MAX_SIDE} pixels per side, not ${width}x${height}`);
  if (pixels.length !== width * height * pixelBytes) {
    throw new Error(`${width}x${height} ${layout} needs ${width * height * pixelBytes} bytes, not ${pixels.length}`);
  }
  const rowBytes = width * pixelBytes + 1;
  const blockRows = Math.min(BLOCK_ROWS, height);
  const blockBytes = blockRows * rowBytes;
  const blocks = Math.ceil(height / blockRows);

  const images = filterImage(pixels, rowBytes - 1, height, pixelBytes);
  const { rows, parse, table, bits } = rowBytes - 1 > FILTERED_ROW_BYTES[window]
    ? compress(images[SUB]!, blockBytes, window, SEARCH_DEPTH, PARSE_ROUNDS)
    : searchFilters(images, rowBytes, blockBytes, window);

  const tableStart = HEADER_BYTES + 4 * blocks;
  const stream = new Uint8Array(tableStart + Math.ceil(bits / 8) + 8 * blocks + 8);
  const view = new DataView(stream.buffer);
  const out = new BitWriter(stream, tableStart);
  writeTable(out, table);
  out.align(4);
  const literalCodes = canonicalCodes(table.literals);
  const distanceCodes = canonicalCodes(table.distances);
  let block = 0;
  let open = false;
  for (const symbol of parse.symbols) {
    if (!open) {
      view.setUint32(HEADER_BYTES + 4 * block, out.length);
      out.write(++block === blocks ? 0b101 : 0b100, 3);
      open = true;
    }
    if (symbol <= END_OF_BLOCK) {
      out.write(literalCodes[symbol]!, table.literals[symbol]!);
      if (symbol < END_OF_BLOCK) continue;
      out.align(block === blocks ? 1 : 4);
      open = false;
      continue;
    }
    const length = LENGTH.symbol[symbol >>> 16]!;
    const distance = DISTANCE.symbol[symbol & 0xffff]!;
    out.write(literalCodes[END_OF_BLOCK + 1 + length]!, table.literals[END_OF_BLOCK + 1 + length]!);
    out.write((symbol >>> 16) - LENGTH.base[length]!, LENGTH.extra[length]!);
    out.write(distanceCodes[distance]!, table.distances[distance]!);
    out.write((symbol & 0xffff) - DISTANCE.base[distance]!, DISTANCE.extra[distance]!);
  }
  view.setUint32(out.length, adler32(rows));
  view.setUint32(0, out.length + 4);
  view.setUint8(4, type);
  view.setUint8(5, depth);
  view.setUint16(6, window);
  view.setUint16(8, width);
  view.setUint16(10, height);
  view.setUint16(16, blockRows);
  view.setUint16(18, blocks);
  return stream.slice(0, out.length + 4);
}
