import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { encodeFontPack, FONT_PACK, isWide, type PackGlyph } from "../contracts/spec/font-pack.ts";

/** A synthetic glyph: a full first row, an empty second, then a pattern that
 *  names its codepoint. engine/core/src/system_font.rs draws the same one. */
function glyph(codepoint: number, em: number): PackGlyph {
  const scale = em / 16;
  const wide = isWide(codepoint);
  const [w, h, rise] = [(wide ? 14 : 7) * scale, (wide ? 15 : 11) * scale, (wide ? 13 : 11) * scale];
  const coverage = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) coverage[y * w + x] = y === 0 ? 15 : y === 1 ? 0 : (x + 2 * y + codepoint) % 16;
  }
  return { codepoint, advance: (wide ? 16 : 9) * scale, left: codepoint === 0xee ? -scale : scale, rise, w, h, coverage };
}

const COMMON = [0x20, 0xe9, 0xee, 0x4e2d, 0x6587];
const RARE = [0x0e01, 0x9f98];
const strike = (px: number, bold: boolean, codepoints: number[]) => ({
  px,
  bold,
  glyphs: codepoints.map((cp) =>
    cp === 0x20 ? { codepoint: cp, advance: px / 4, left: 0, rise: 0, w: 0, h: 0, coverage: new Uint8Array(0) } : glyph(cp, px)),
});

const FIXTURES = {
  "system-font.pack": encodeFontPack([strike(16, false, COMMON), strike(32, false, COMMON), strike(32, true, COMMON.filter((cp) => cp !== 0xee))]),
  "system-font-extension.pack": encodeFontPack([strike(16, false, [...COMMON, ...RARE])]),
};

for (const [name, bytes] of Object.entries(FIXTURES)) {
  test(`the engine's fixture ${name} is what the encoder writes`, () => {
    const path = new URL(`../engine/core/tests/data/${name}`, import.meta.url);
    if (process.env.UPDATE_FIXTURES === "1") writeFileSync(path, bytes);
    expect(Buffer.compare(readFileSync(path), bytes)).toBe(0);
  });
}

test("a strike's head gives the box that holds every glyph", () => {
  const view = new DataView(FIXTURES["system-font.pack"].buffer);
  expect(view.getUint32(0, true)).toBe(FONT_PACK.magic);
  expect(view.getUint32(8, true)).toBe(view.byteLength);
  const at = FONT_PACK.headerBytes;
  expect([0, 1, 2, 3, 4, 5].map((i) => view.getUint8(at + i))).toEqual([16, 0, 13, 2, 1, 15]);
  expect(view.getUint32(at + 24, true)).toBe(COMMON.length);
});

test("a wide glyph advances one em whatever it was given", () => {
  const pack = encodeFontPack([{ px: 16, bold: false, glyphs: [{ ...glyph(0x4e2d, 16), advance: 13 }] }]);
  const view = new DataView(pack.buffer);
  expect(view.getUint8(view.getUint32(FONT_PACK.headerBytes + 16, true))).toBe(16);
});

test("the encoder refuses what the format cannot hold", () => {
  const good = glyph(0xe9, 16);
  const pack = (glyphs: PackGlyph[]) => () => encodeFontPack([{ px: 16, bold: false, glyphs }]);
  expect(pack([good, good])).toThrow("twice");
  expect(pack([{ ...good, left: -200 }])).toThrow("left");
  expect(pack([{ ...good, advance: 300 }])).toThrow("advance");
  expect(() => encodeFontPack([])).toThrow("strikes");
});
