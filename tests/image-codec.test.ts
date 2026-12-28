// The QOI chunk stream of IMG entries (contracts/spec/spec.ts): encoder and
// decoder agree, and the engine decodes the same bytes
// (engine/modules/media/src/tests.rs holds the vector below).
import { expect, test } from "bun:test";
import { IMG_FLAG_LINEAR, IMG_FLAG_QOI, IMG_FLAG_RLE, packbitsDecode, qoiDecode, qoiEncode, TEX_FORMAT } from "../contracts/spec/spec.ts";
import { encodeImageEntry, encodeSpriteEntry } from "../framework/compiler/pak.ts";
import { encodeStaticImage } from "../framework/compiler/raster-assets.ts";

const VECTOR = [
  [0, 0, 0, 255], [0, 0, 0, 255], // a run from the start
  [10, 20, 30, 255], // three bytes
  [11, 20, 29, 255], // a small difference
  [21, 28, 38, 255], // a difference around green's
  [1, 2, 3, 4], // four bytes
  [10, 20, 30, 255], // from the table
  [10, 20, 30, 255], [10, 20, 30, 255], // a run at the end
];
const STREAM = [0xc1, 0xfe, 10, 20, 30, 0x79, 0xa8, 0xa9, 0xff, 1, 2, 3, 4, 9, 0xc1];

test("each kind of chunk", () => {
  const pixels = new Uint8Array(VECTOR.flat());
  expect([...qoiEncode(pixels)]).toEqual(STREAM);
  expect(qoiDecode(new Uint8Array(STREAM), VECTOR.length)).toEqual(pixels);
});

test("any picture comes back as it was", () => {
  let state = 7;
  const next = () => (state = (state * 1103515245 + 12345) & 0x7fffffff) >> 8;
  for (const spread of [2, 9, 64, 256]) {
    const pixels = new Uint8Array(64 * 64 * 4);
    for (let i = 0; i < pixels.length; i += 4) {
      const from = i === 0 || next() % 16 === 0 ? [next(), next(), next(), next() % 3 ? 255 : next()] : [...pixels.subarray(i - 4, i)];
      if (next() % 3) for (let c = 0; c < 3; c++) from[c]! += (next() % spread) - (spread >> 1);
      pixels.set(from.map((v) => v & 255), i);
    }
    expect(qoiDecode(qoiEncode(pixels), 64 * 64)).toEqual(pixels);
  }
});

test("a malformed stream is refused", () => {
  for (const bad of [STREAM.slice(0, -1), [...STREAM, 0xc0], STREAM.slice(0, 4), [...STREAM.slice(0, -1), 0xc2]]) {
    expect(qoiDecode(new Uint8Array(bad), VECTOR.length)).toBeNull();
  }
});

test("an RGBA8 entry takes the smaller stream", () => {
  const flat = encodeImageEntry({ width: 16, height: 16, rgba: new Uint8Array(16 * 16 * 4).fill(9) }, TEX_FORMAT.RGBA8, IMG_FLAG_LINEAR);
  expect(flat[5]).toBe(IMG_FLAG_LINEAR | IMG_FLAG_QOI);
  expect(qoiDecode(flat.subarray(8), 256)).toEqual(new Uint8Array(1024).fill(9));
  const noise = new Uint8Array([7, 9, 200, 1, 90, 3, 5, 250]);
  const entry = encodeImageEntry({ width: 2, height: 1, rgba: noise }, TEX_FORMAT.RGBA8);
  expect([entry[5], [...entry.subarray(8)]]).toEqual([0, [...noise]]);
});

test("grayscale baking preserves sampling, luminance and straight alpha without RGB quantization", () => {
  const rgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 91, 91, 91, 255]);
  const img = { width: 2, height: 2, rgba };
  expect(encodeStaticImage(img, undefined)[4]).toBe(TEX_FORMAT.RGBA8);
  expect([...encodeStaticImage(img, { linear: true, format: "indexed8" }, true)]).toEqual([
    2, 0, 2, 0, TEX_FORMAT.GRAY8, IMG_FLAG_LINEAR, 0, 0, 54, 182, 19, 91,
  ]);
  rgba[3] = 0;
  rgba[7] = 129;
  expect([...encodeStaticImage(img, { linear: true }, true)]).toEqual([
    2, 0, 2, 0, TEX_FORMAT.GRAY_ALPHA8, IMG_FLAG_LINEAR, 0, 0, 54, 0, 182, 129, 19, 255, 91, 255,
  ]);
  expect(() => encodeStaticImage(img, { format: "rgb565" }, true)).toThrow(/opaque/);
  const atlas = { atlasW: 2, atlasH: 2, frameCount: 4, cols: 2, frameStep: 7, rgba };
  const sprite = encodeSpriteEntry(atlas, TEX_FORMAT.RGBA8, true);
  expect([...sprite.slice(4, 16)]).toEqual([TEX_FORMAT.GRAY_ALPHA8, 0, 4, 0, 2, 0, 7, 0, 0, 0, 0, 0]);
  expect(sprite.slice(16)).toEqual(encodeStaticImage(img, undefined, true).slice(8));
  rgba.fill(255);
  rgba[3] = 7;
  expect([...encodeStaticImage(img, undefined, true).slice(4)]).toEqual([TEX_FORMAT.A8, 0, 0, 0, 7, 255, 255, 255]);
});

test("grayscale packs only smaller streams and chooses an indexed image only for a lossless memory saving", () => {
  const rgba = new Uint8Array(64 * 32 * 4).fill(255);
  const img = { width: 64, height: 32, rgba };
  const opaque = encodeStaticImage(img, { linear: true }, true);
  expect(opaque[4]).toBe(TEX_FORMAT.GRAY8);
  expect(opaque[5]).toBe(IMG_FLAG_RLE | IMG_FLAG_LINEAR);
  expect(packbitsDecode(opaque.subarray(8), 2048)).toEqual(new Uint8Array(2048).fill(255));
  rgba.fill(0, 0, 1024 * 4);
  const indexed = encodeStaticImage(img, undefined, true);
  expect(indexed[4]).toBe(TEX_FORMAT.INDEXED8);
  expect(indexed[5]).toBe(IMG_FLAG_RLE);
  expect([...indexed.slice(8, 16)]).toEqual([0, 0, 0, 0, 255, 255, 255, 255]);
  expect(packbitsDecode(indexed.subarray(1032), 2048)).toEqual(new Uint8Array(2048).fill(1, 1024));
  for (let y = 0; y < 256; y++) rgba.set([y, y, y, 128], y * 4);
  expect(encodeStaticImage(img, { format: "indexed8" }, true)[4]).toBe(TEX_FORMAT.GRAY_ALPHA8);
});
