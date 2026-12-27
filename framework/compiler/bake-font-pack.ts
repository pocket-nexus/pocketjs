// framework/compiler/bake-font-pack.ts — whole character sets into a FONT PACK
// (contracts/spec/font-pack.ts), the file a device's system font is.
import type { Font } from "opentype.js";
import type { PackGlyph } from "../../contracts/spec/font-pack.ts";
import { isUnseen, isWide } from "../../contracts/spec/font-pack.ts";
import { type Contour, flatten, rasterize } from "./bake-font.ts";

/** Vertical samples per pixel: a horizontal stroke of an ideograph is about
 *  a pixel thick, and its two edges carry its weight. */
const ROWS = 9;

/** The ink a cell has room for, in ems from the pen and the baseline. Every
 *  glyph of a strike is drawn from a cell of one size, so a single wide sign
 *  would widen them all. */
const ROOM = { left: 0.1, right: 1.05, above: 1.02, below: 0.32 };

interface Outline {
  contours: Contour[];
  advance: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function outlineOf(face: Font, codepoint: number, px: number): Outline | null {
  const index = face.charToGlyphIndex(String.fromCodePoint(codepoint));
  if (index <= 0) return null;
  const glyph = face.glyphs.get(index);
  const outline: Outline = {
    contours: flatten(glyph.getPath(0, 0, px), 12),
    advance: ((glyph.advanceWidth ?? 0) * px) / face.unitsPerEm,
    x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity,
  };
  for (const { x, y } of outline.contours.flat()) {
    outline.x0 = Math.min(outline.x0, x);
    outline.y0 = Math.min(outline.y0, y);
    outline.x1 = Math.max(outline.x1, x);
    outline.y1 = Math.max(outline.y1, y);
  }
  return outline;
}

/** How much of its size a glyph keeps to fit the cell: 1 when it does. */
function fit(outline: Outline, px: number): number {
  const over = (ink: number, room: number) => (ink > room * px ? (room * px) / ink : 1);
  return Math.min(1, over(-outline.x0, ROOM.left), over(outline.x1, ROOM.right), over(-outline.y0, ROOM.above), over(outline.y1, ROOM.below));
}

/** One glyph at `px` from the first face that maps it, or, when that one does
 *  not fit the cell, from the first whose does. One that fits nowhere is
 *  scaled down; a mark that is drawn over its neighbours is left out. */
export function bakePackGlyph(faces: readonly Font[], codepoint: number, px: number): PackGlyph | null {
  const candidates = faces.map((face) => outlineOf(face, codepoint, px)).filter((outline) => outline !== null);
  if (candidates.length === 0) return null;
  const wide = isWide(codepoint);
  // A wide glyph takes one em: an outline of another advance is centred in it.
  if (wide) {
    for (const outline of candidates) {
      const shift = (px - outline.advance) / 2;
      for (const point of outline.contours.flat()) point.x += shift;
      outline.x0 += shift;
      outline.x1 += shift;
      outline.advance = px;
    }
  }
  const outline = candidates.find((candidate) => fit(candidate, px) === 1) ?? candidates[0]!;
  const scale = outline.contours.length ? fit(outline, px) : 1;
  if (scale < 1 && (outline.advance < 1 || scale < 0.4)) return null;
  const advance = Math.min(255, Math.max(0, Math.round(wide ? px : outline.advance * scale)));
  const empty = { codepoint, advance, left: 0, rise: 0, w: 0, h: 0, coverage: new Uint8Array(0) };
  if (outline.contours.length === 0) return empty;
  const left = Math.floor(outline.x0 * scale);
  const top = Math.floor(outline.y0 * scale);
  const w = Math.max(1, Math.ceil(outline.x1 * scale) - left);
  const h = Math.max(1, Math.ceil(outline.y1 * scale) - top);
  for (const point of new Set(outline.contours.flat())) {
    point.x = point.x * scale - left;
    point.y = point.y * scale - top;
  }
  return trim({ ...empty, left, rise: -top, w, h, coverage: rasterize(outline.contours, w, h, ROWS).map((alpha) => Math.round((alpha * 15) / 255)) });
}

/** The glyph without its empty outer rows and columns. */
function trim(glyph: PackGlyph): PackGlyph {
  const { w, h, coverage } = glyph;
  const inked = (x0: number, y0: number, x1: number, y1: number): boolean => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (coverage[y * w + x]) return true;
    return false;
  };
  let [x0, y0, x1, y1] = [0, 0, w, h];
  while (y0 < y1 && !inked(0, y0, w, y0 + 1)) y0++;
  while (y1 > y0 && !inked(0, y1 - 1, w, y1)) y1--;
  if (y0 === y1) return { ...glyph, left: 0, rise: 0, w: 0, h: 0, coverage: new Uint8Array(0) };
  while (!inked(x0, y0, x0 + 1, y1)) x0++;
  while (!inked(x1 - 1, y0, x1, y1)) x1--;
  const cut = new Uint8Array((x1 - x0) * (y1 - y0));
  for (let y = y0; y < y1; y++) cut.set(coverage.subarray(y * w + x0, y * w + x1), (y - y0) * (x1 - x0));
  return { ...glyph, left: glyph.left + x0, rise: glyph.rise - y0, w: x1 - x0, h: y1 - y0, coverage: cut };
}

function decoded(label: string, bytes: Iterable<readonly number[]>): Set<number> {
  const decoder = new TextDecoder(label, { fatal: true });
  const out = new Set<number>();
  for (const pair of bytes) {
    try {
      for (const character of decoder.decode(new Uint8Array(pair))) out.add(character.codePointAt(0)!);
    } catch {
      // the set leaves this position empty
    }
  }
  return out;
}

function* rows(from: number, to: number): Generator<readonly number[]> {
  for (let row = from; row <= to; row++) for (let cell = 0xa1; cell <= 0xfe; cell++) yield [row, cell];
}

/** Named character sets. `latin` is what an application's text names outside
 *  its own source: European letters, punctuation, arrows, operators, frames. */
export const CHARSETS: Readonly<Record<string, () => Iterable<number>>> = {
  latin: () => ranges([
    [0x20, 0x7e], [0xa0, 0x24f], [0x2b0, 0x36f], [0x370, 0x3ff], [0x400, 0x52f], [0x1e00, 0x1eff],
    [0x2000, 0x206f], [0x2070, 0x20bf], [0x2100, 0x218f], [0x2190, 0x21ff], [0x2200, 0x22ff],
    [0x2500, 0x25ff],
  ]),
  /** Signs that stand alone between words: technical and enclosed ones,
   *  dingbats, emoji of one codepoint. One strike of them serves the others,
   *  since no word mixes them with letters. */
  symbols: () => [
    ...ranges([[0x2300, 0x23ff], [0x2460, 0x24ff], [0x2600, 0x27bf], [0x2b00, 0x2b5f]]),
    ...[...ranges([[0x1f000, 0x1faff]])].filter((cp) => /\p{Emoji}/u.test(String.fromCodePoint(cp))),
  ],
  /** Simplified Chinese in everyday use (6,763 ideographs), kana, bopomofo,
   *  fullwidth forms. */
  gb2312: () => new Set([...decoded("gb2312", rows(0xa1, 0xf7)), ...ranges([[0x3000, 0x303f], [0x3041, 0x30ff], [0x3105, 0x312f], [0xff01, 0xffe6]])]),
  /** The 3,755 most frequent ideographs of gb2312 (its level 1), its marks,
   *  kana and fullwidth forms. */
  "gb2312-1": () => new Set([...decoded("gb2312", rows(0xa1, 0xa9)), ...decoded("gb2312", rows(0xb0, 0xd7)), ...ranges([[0x3000, 0x303f], [0x3041, 0x30ff], [0xff01, 0xffe6]])]),
  /** The Japanese ideographs of JIS X 0208 level 1. */
  jis1: () => decoded("euc-jp", rows(0xb0, 0xcf)),
  /** Traditional Chinese in everyday use: Big5 level 1. */
  big5: () => decoded("big5", (function* () {
    for (let lead = 0xa4; lead <= 0xc6; lead++) {
      for (let trail = 0x40; trail <= 0xfe; trail++) if (trail <= 0x7e || trail >= 0xa1) yield [lead, trail];
    }
  })()),
  /** The private use areas, where an icon font keeps its icons. */
  icons: () => ranges([[0xe000, 0xf8ff], [0xf0000, 0xffffd]]),
  /** Everything a face can map but `icons`. */
  all: () => ranges([[0x20, 0xd7ff], [0xf900, 0xfffc], [0x10000, 0x323af]]),
};

function* ranges(list: readonly (readonly [number, number])[]): Generator<number> {
  for (const [from, to] of list) for (let cp = from; cp <= to; cp++) yield cp;
}

/** Whether a font may have a glyph for `codepoint`. */
export function isDrawable(codepoint: number): boolean {
  return codepoint >= 0x20 && !isUnseen(codepoint) && codepoint !== 0xfffd;
}
