// The QOI chunk stream of IMG entries (contracts/spec/spec.ts): encoder and
// decoder agree, and the engine decodes the same bytes
// (engine/modules/media/src/tests.rs holds the vector below).
import { expect, test } from "bun:test";
import { IMG_FLAG_LINEAR, IMG_FLAG_QOI, qoiDecode, qoiEncode, TEX_FORMAT } from "../contracts/spec/spec.ts";
import { encodeImageEntry } from "../framework/compiler/pak.ts";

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
