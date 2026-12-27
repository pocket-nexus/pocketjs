import { FONT_PACK_MODEL } from "./font-pack-model.ts";

/** Font pack v1: the glyphs of whole character sets, baked at a device's sizes
 * and held once per device (docs/SYSTEM-FONT.md). engine/core/src/system_font.rs
 * reads it in place, from mapped flash or from memory. All integers are LE and
 * every measure is in raster px of the strike.
 *
 *   Header (16 bytes)
 *     +0  u32 magic   +4 u16 version   +6 u16 strikeCount
 *     +8  u32 bytes   the pack's length
 *     +12 u32 identity  FNV-1a of every byte after the header
 *   Strike (32 bytes each, after the header)
 *     +0  u8  px      px of the em
 *     +1  u8  flags   bit 0 = bold
 *     +2  u8  ascent  rows of ink above the baseline, at most
 *     +3  u8  descent rows of ink below it, at most
 *     +4  u8  left    columns of ink left of the pen, at most
 *     +5  u8  right   columns of ink right of the pen, at most
 *     +6  u16 blockCount
 *     +8  u32 pages   offset of PAGE_COUNT x u16: the block of codepoint >> 8,
 *                     plus 1; 0 = no glyph in that page
 *     +12 u32 blocks  offset of blockCount blocks: u32 base, 256 x u16 entry.
 *                     Entry 0 = no glyph; else the record is at
 *                     data + base + (entry - 1) * RECORD_ALIGN
 *     +16 u32 data    offset of the records
 *     +20 u32 dataBytes
 *     +24 u32 glyphCount
 *     +28 u32 0
 *   Record (aligned to RECORD_ALIGN)
 *     +0  u8  advance
 *     +1  i8  left    the pen to the ink's first column
 *     +2  i8  rise    the baseline up to the ink's first row
 *     +3  u8  w   +4 u8 h   ink box
 *     +5  the ink box's coverage in 16 levels, row by row, entropy coded: a
 *         range asymmetric numeral system over FONT_PACK_MODEL, where a
 *         sample's shares depend on four samples already decoded
 *         (coverageContext). The state starts as the first four bytes, BE.
 *         For each sample: slot = state % MODEL_TOTAL; the level is the one
 *         whose shares hold slot; state = share * (state / MODEL_TOTAL) +
 *         slot - (shares below it); while state < STATE_LOW: state = state *
 *         256 + the next byte.
 *
 * A strike can leave characters to the others: one it lacks is drawn from the
 * strike nearest to its px that has it, of its weight first, scaled.
 *
 * A codepoint in WIDE advances one em, whatever its record says: text is
 * measured without reading its glyphs. */
export const FONT_PACK = Object.freeze({
  magic: 0x4b504650, // 'PFPK'
  version: 1,
  headerBytes: 16,
  strikeBytes: 32,
  flagBold: 1,
  pageCount: 0x1100,
  blockBytes: 4 + 256 * 2,
  recordHead: 5,
  recordAlign: 4,
  modelContexts: 144,
  modelTotal: 4096,
  stateLow: 1 << 23,
  maxStrikes: 16,
});

/** Codepoints one em wide: ideographs, kana, hangul, fullwidth forms, emoji. */
export const FONT_PACK_WIDE: readonly (readonly [number, number])[] = Object.freeze([
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe4f],
  [0xff01, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1faff],
  [0x20000, 0x3ffff],
] as const);

export function isWide(codepoint: number): boolean {
  return FONT_PACK_WIDE.some(([from, to]) => codepoint >= from && codepoint <= to);
}

/** Codepoints that no font draws: controls (without the tab), joiners, marks
 *  of direction, variation selectors, tags, and the skin tones that one
 *  colour cannot show. They take no room in a text whose own font has no
 *  glyph for them. */
export const FONT_PACK_UNSEEN: readonly (readonly [number, number])[] = Object.freeze([
  [0x00, 0x08],
  [0x0a, 0x1f],
  [0x7f, 0x9f],
  [0xad, 0xad],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0x1f3fb, 0x1f3ff],
  [0xe0000, 0xe0fff],
] as const);

export function isUnseen(codepoint: number): boolean {
  return FONT_PACK_UNSEEN.some(([from, to]) => codepoint >= from && codepoint <= to);
}

/** The slot of the first system face in GLYPH_RUN, after the atlas slots
 *  (spec.ts MAX_FONT_SLOTS), and how many there are. */
export const SYSTEM_FONT_SLOT = 64;
export const SYSTEM_FONT_SLOTS = 32;

/** One glyph as rasterized: `coverage` is w x h samples in 16 levels (0..15). */
export interface PackGlyph {
  codepoint: number;
  advance: number;
  left: number;
  /** Rows from the baseline up to the ink's first row (positive = above). */
  rise: number;
  w: number;
  h: number;
  coverage: Uint8Array;
}

export interface PackStrike {
  px: number;
  bold: boolean;
  glyphs: readonly PackGlyph[];
}

/** A sample's context: its left and upper neighbours in four classes, the two
 *  upper corners in three. Outside the ink box is empty. */
export function coverageContext(levels: Uint8Array, width: number, x: number, y: number): number {
  const level = (dx: number, dy: number): number => {
    const [at, line] = [x + dx, y + dy];
    return at < 0 || at >= width || line < 0 ? 0 : levels[line * width + at]!;
  };
  const four = (value: number) => (value === 0 ? 0 : value < 8 ? 1 : value < 15 ? 2 : 3);
  const three = (value: number) => (value === 0 ? 0 : value < 15 ? 1 : 2);
  return four(level(-1, 0)) * 36 + four(level(0, -1)) * 9 + three(level(1, -1)) * 3 + three(level(-1, -1));
}

/** Shares of FONT_PACK.modelTotal for each level in each context, none zero. */
export function normalizeModel(counts: readonly (readonly number[])[]): number[][] {
  const total = FONT_PACK.modelTotal;
  return counts.map((row) => {
    const sum = row.reduce((a, b) => a + b, 0);
    if (sum === 0) return row.map(() => total / row.length);
    const shares = row.map((count) => Math.max(1, Math.round((count * total) / sum)));
    let over = shares.reduce((a, b) => a + b, 0) - total;
    while (over !== 0) {
      // The largest share changes least in proportion.
      const at = shares.indexOf(Math.max(...shares));
      const step = over > 0 ? Math.min(over, shares[at]! - 1) : over;
      shares[at]! -= step;
      over -= step;
    }
    return shares;
  });
}

const CUMULATIVE = FONT_PACK_MODEL.map((shares) => {
  let at = 0;
  return shares.map((share) => (at += share) - share);
});

/** The coverage of an ink box as rANS bytes (Duda 2013): the coder's state
 *  carries log2(modelTotal / share) bits for each sample, last one first. */
function encodeCoverage(levels: Uint8Array, width: number): Uint8Array {
  const out: number[] = [];
  let state = FONT_PACK.stateLow;
  for (let i = levels.length - 1; i >= 0; i--) {
    const context = coverageContext(levels, width, i % width, Math.floor(i / width));
    const share = FONT_PACK_MODEL[context]![levels[i]!]!;
    const most = (FONT_PACK.stateLow / FONT_PACK.modelTotal) * 256 * share;
    while (state >= most) {
      out.push(state % 256);
      state = Math.floor(state / 256);
    }
    state = Math.floor(state / share) * FONT_PACK.modelTotal + (state % share) + CUMULATIVE[context]![levels[i]!]!;
  }
  for (let byte = 0; byte < 4; byte++) {
    out.push(state % 256);
    state = Math.floor(state / 256);
  }
  return new Uint8Array(out.reverse());
}

function fits(value: number, from: number, to: number, what: string, codepoint: number): number {
  if (Number.isInteger(value) && value >= from && value <= to) return value;
  throw new RangeError(`font pack: ${what} ${value} of U+${codepoint.toString(16)} is outside ${from}..${to}`);
}

function fnv1a(bytes: Uint8Array): number {
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193);
  return hash >>> 0;
}

export function encodeFontPack(strikes: readonly PackStrike[]): Uint8Array {
  const F = FONT_PACK;
  if (strikes.length < 1 || strikes.length > F.maxStrikes) throw new RangeError(`font pack: ${strikes.length} strikes`);
  const sections: { at: number; bytes: Uint8Array }[] = [];
  const head = new Uint8Array(F.headerBytes + strikes.length * F.strikeBytes);
  const view = new DataView(head.buffer);
  let end = head.length;
  const place = (bytes: Uint8Array): number => {
    const at = end;
    sections.push({ at, bytes });
    end += (bytes.length + 3) & ~3;
    return at;
  };
  strikes.forEach((strike, index) => {
    const glyphs = [...strike.glyphs].sort((a, b) => a.codepoint - b.codepoint);
    const box = { ascent: 0, descent: 0, left: 0, right: 1 };
    for (const glyph of glyphs) {
      if (glyph.w === 0 || glyph.h === 0) continue;
      box.ascent = Math.max(box.ascent, glyph.rise);
      box.descent = Math.max(box.descent, glyph.h - glyph.rise);
      box.left = Math.max(box.left, -glyph.left);
      box.right = Math.max(box.right, glyph.left + glyph.w);
    }
    if (box.ascent + box.descent < 1) box.ascent = 1;
    const pages = new Uint16Array(F.pageCount);
    const blocks: { base: number; entries: Uint16Array }[] = [];
    const records: Uint8Array[] = [];
    let data = 0;
    let last = -1;
    for (const glyph of glyphs) {
      const cp = glyph.codepoint;
      if (cp === last) throw new Error(`font pack: U+${cp.toString(16)} appears twice in one strike`);
      last = cp;
      const page = fits(cp, 0, 0x10ffff, "codepoint", cp) >> 8;
      if (pages[page] === 0) {
        blocks.push({ base: data, entries: new Uint16Array(256) });
        pages[page] = blocks.length;
      }
      const block = blocks[pages[page]! - 1]!;
      block.entries[cp & 255] = fits((data - block.base) / F.recordAlign + 1, 1, 0xffff, "record offset", cp);
      const ink = glyph.w > 0 && glyph.h > 0;
      const coded = ink ? encodeCoverage(glyph.coverage, glyph.w) : new Uint8Array(0);
      const record = new Uint8Array((F.recordHead + coded.length + F.recordAlign - 1) & -F.recordAlign);
      record[0] = isWide(cp) ? strike.px : fits(glyph.advance, 0, 255, "advance", cp);
      record[1] = ink ? fits(glyph.left, -128, 127, "left edge", cp) : 0;
      record[2] = ink ? fits(glyph.rise, -128, 127, "rise", cp) : 0;
      record[3] = ink ? fits(glyph.w, 1, 255, "width", cp) : 0;
      record[4] = ink ? fits(glyph.h, 1, 255, "height", cp) : 0;
      record.set(coded, F.recordHead);
      records.push(record);
      data += record.length;
    }
    const table = new Uint8Array(blocks.length * F.blockBytes);
    const tableView = new DataView(table.buffer);
    blocks.forEach((block, i) => {
      tableView.setUint32(i * F.blockBytes, block.base, true);
      block.entries.forEach((entry, j) => tableView.setUint16(i * F.blockBytes + 4 + j * 2, entry, true));
    });
    const pageBytes = new Uint8Array(F.pageCount * 2);
    const pageView = new DataView(pageBytes.buffer);
    pages.forEach((block, i) => pageView.setUint16(i * 2, block, true));
    const recordBytes = new Uint8Array(data);
    let at = 0;
    for (const record of records) {
      recordBytes.set(record, at);
      at += record.length;
    }
    const o = F.headerBytes + index * F.strikeBytes;
    head[o] = fits(strike.px, 1, 255, "px", 0);
    head[o + 1] = strike.bold ? F.flagBold : 0;
    head[o + 2] = fits(box.ascent, 0, 255, "ascent", 0);
    head[o + 3] = fits(box.descent, 0, 255, "descent", 0);
    head[o + 4] = fits(box.left, 0, 255, "left", 0);
    head[o + 5] = fits(box.right, 1, 255, "right", 0);
    view.setUint16(o + 6, blocks.length, true);
    view.setUint32(o + 8, place(pageBytes), true);
    view.setUint32(o + 12, place(table), true);
    view.setUint32(o + 16, place(recordBytes), true);
    view.setUint32(o + 20, data, true);
    view.setUint32(o + 24, glyphs.length, true);
  });
  view.setUint32(0, F.magic, true);
  view.setUint16(4, F.version, true);
  view.setUint16(6, strikes.length, true);
  view.setUint32(8, end, true);
  const out = new Uint8Array(end);
  out.set(head);
  for (const section of sections) out.set(section.bytes, section.at);
  new DataView(out.buffer).setUint32(12, fnv1a(out.subarray(F.headerBytes)), true);
  return out;
}
