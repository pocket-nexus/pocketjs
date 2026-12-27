#!/usr/bin/env bun
// tools/build/sifli/epic.ts — bake a bundle's images and sprite atlases into the
// EPIC native texture table that gfx/sifli/render-epic registers with the executor.
//
//   bun tools/build/sifli/epic.ts --bundle <app.pkb> --out <app.epic> [--opaque RRGGBB] [--rgb888] [--raw]
//   bun tools/build/sifli/epic.ts --pak <assets.pak> --out <app.epic> [--opaque RRGGBB] [--rgb888] [--raw]
//
// Table (little-endian, payloads 64-byte aligned):
//   header 16 B   u32 magic "EPIC", u16 version 2, u16 count, u32 total bytes, u32 0
//   entry  32 B   u64 source, u32 offset, u32 length, u16 width, u16 height,
//                 u8 format, u8 flags (1: every pixel of the source is opaque),
//                 u16 strips, u64 0
// Entries are sorted by source, one per distinct source. The payload shows the
// texture cut into `strips` pieces of equal width that lie one below the other,
// the left one first; width and height are those of the payload. The source is the
// FNV-1a 64 of the texture as the core holds it, a u32 in place of each byte:
// width | height << 16, the format, the 1024-byte palette for INDEXED8, then the
// decoded pixels, padded with zeros to a whole word. The renderer computes the
// same digest from the texture view to find a native copy, so software fallback
// keeps reading the portable bytes. Images that differ only in their IMG flags
// share an entry: the renderer takes the sampling mode from the texture view.
//   RGB565   -> RGB565 (copied directly, red in the high bits)
//   BGR565   -> RGB565 (red and blue swapped)
//   RGBA8    -> BGRA8888, or RGB565 composited over --opaque at bake time, or
//               RGB888 with --rgb888 when every pixel is opaque (VG Lite does
//               not read it)
//   ABGR4444 -> BGRA8888 (4-bit channels expanded)
//   INDEXED8 -> L8: a 1024-byte BGRA palette, then the indices
// An EZIP stream (tools/build/sifli/ezip.ts) of the same pixels replaces the
// payload if it takes less of the table and --raw is absent. The stream is
// ARGB8888 for an image with transparency, else RGB565 if that keeps every bit,
// else RGB888. Its window is 2048 bytes, the only one that SF32LB57x decodes.
// RGB888 payloads stay raw: the executor dithers those and no streams. So does an
// image one pixel wide or high, which chips without SRAM copies cannot decode.
//
// To draw a part of a stream the engine decodes full rows from the start of the
// 32-row block that holds the first one. The stream of a sprite atlas is cut
// between the columns, so that a frame needs no pixels of the frames beside it.
// Every other payload is one strip. A narrow part of a wide image costs the
// engine more than raw pixels do. The smaller payload wins regardless: flash is
// the scarcer resource.

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { IMG_FLAG_QOI, IMG_FLAG_RLE, TEX_FORMAT, TEX_MAX_DIM, packbitsDecode, qoiDecode } from "../../../contracts/spec/spec.ts";
import { BUNDLE_SECTION, decodeBundle, findSection } from "../../../contracts/spec/bundle.ts";
import { unpack } from "../../../framework/compiler/pak.ts";
import { EZIP_MAX_SIDE, encodeEzip, type EzipLayout } from "./ezip.ts";

export const EPIC_MAGIC = 0x43495045; // "EPIC" as LE u32
export const EPIC_VERSION = 2;
export const EPIC_HEADER_SIZE = 16;
export const EPIC_ENTRY_SIZE = 32;
export const EPIC_ALIGN = 64;
export const EPIC_RGB565 = 0;
export const EPIC_BGRA8888 = 1;
export const EPIC_L8 = 2;
export const EPIC_RGB888 = 3;
export const EPIC_EZIP = 4;
export const EPIC_FLAG_OPAQUE = 1;
const PALETTE_BYTES = 1024;
const IMG_HEADER = 8;
const SPRITE_HEADER = 16;

/** A texture as the core uploads it: palette and pixels after RLE decoding. */
export interface PortableTexture {
  readonly width: number;
  readonly height: number;
  readonly format: number;
  readonly flags: number;
  /** Columns of a sprite atlas. Without a value the texture is one image. */
  readonly columns?: number;
  readonly palette: Uint8Array | null;
  readonly pixels: Uint8Array;
}

export interface BakeOptions {
  /** Composite RGBA8 over this color and store opaque RGB565. */
  readonly opaque?: readonly [number, number, number];
  /** Store opaque RGBA8 images as RGB888, which EPIC dithers on SF32LB57x. */
  readonly rgb888?: boolean;
  /** Store no EZIP streams. */
  readonly raw?: boolean;
}

/** A payload of the table and its EPIC_* format. */
export interface NativePixels {
  readonly format: number;
  readonly payload: Uint8Array;
}

export function parseOpaque(hex: string): readonly [number, number, number] {
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) throw new Error("--opaque expects six hexadecimal digits");
  return [0, 2, 4].map(at => Number.parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];
}

const bytesPerPixel = (format: number): number | undefined =>
  format === TEX_FORMAT.BGR565 || format === TEX_FORMAT.RGB565 || format === TEX_FORMAT.ABGR4444
    ? 2
    : format === TEX_FORMAT.RGBA8
      ? 4
      : format === TEX_FORMAT.INDEXED8
        ? 1
        : undefined;

/** Decode one IMG or sprite atlas entry the way Ui::load_assets does. */
export function decodeImageEntry(key: string, blob: Uint8Array): PortableTexture {
  const sprite = key.startsWith("ui:sprite.");
  const header = sprite ? SPRITE_HEADER : IMG_HEADER;
  if (blob.length < header) throw new Error(`${key}: truncated header`);
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const width = view.getUint16(0, true);
  const height = view.getUint16(2, true);
  const format = blob[4]!;
  const flags = blob[5]!;
  if (sprite && flags !== 0) throw new Error(`${key}: reserved byte 5 is ${flags}, not 0`);
  const bpp = bytesPerPixel(format);
  if (bpp === undefined) throw new Error(`${key}: unsupported texture format ${format}`);
  const pow2 = (value: number) => value > 0 && value <= TEX_MAX_DIM && (value & (value - 1)) === 0;
  if (!pow2(width) || !pow2(height)) throw new Error(`${key}: ${width}x${height} is not a power of two <= ${TEX_MAX_DIM}`);
  let stream = blob.subarray(header);
  let palette: Uint8Array | null = null;
  if (format === TEX_FORMAT.INDEXED8) {
    if (stream.length < PALETTE_BYTES) throw new Error(`${key}: truncated INDEXED8 palette`);
    palette = stream.subarray(0, PALETTE_BYTES);
    stream = stream.subarray(PALETTE_BYTES);
  }
  const length = width * height * bpp;
  let pixels: Uint8Array | null;
  if (flags & IMG_FLAG_RLE) pixels = packbitsDecode(stream, length);
  else if (flags & IMG_FLAG_QOI) pixels = format === TEX_FORMAT.RGBA8 ? qoiDecode(stream, width * height) : null;
  else pixels = stream.length >= length ? stream.subarray(0, length) : null;
  if (!pixels) throw new Error(`${key}: pixel stream does not hold ${length} bytes`);
  return { width, height, format, flags, columns: sprite ? view.getUint16(8, true) : 1, palette, pixels };
}

/** The digest the renderer computes from the core's texture view. */
export function sourceDigest({ width, height, format, palette, pixels }: PortableTexture): bigint {
  let hash = 0xcbf29ce484222325n;
  const step = (word: number) => { hash = BigInt.asUintN(64, (hash ^ BigInt(word >>> 0)) * 0x100000001b3n); };
  step(width | (height << 16));
  step(format);
  for (const bytes of palette ? [palette, pixels] : [pixels]) {
    // A byte past the end is undefined and counts as 0.
    for (let at = 0; at < bytes.length; at += 4) step(bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24));
  }
  return hash;
}

const rgb565 = (red: number, green: number, blue: number) => ((red >> 3) << 11) | ((green >> 2) << 5) | (blue >> 3);

/** Whether every alpha byte of 32-bit pixels is 255. */
const isOpaque = (pixels: Uint8Array) => pixels.every((value, at) => at % 4 !== 3 || value === 255);

/** Whether the core's renderer draws every pixel of the texture opaque. */
export function sourceOpaque({ format, palette, pixels }: PortableTexture): boolean {
  if (format === TEX_FORMAT.RGBA8) return isOpaque(pixels);
  if (format === TEX_FORMAT.ABGR4444) return pixels.every((value, at) => at % 2 === 0 || value >> 4 === 15);
  if (format === TEX_FORMAT.INDEXED8) return pixels.every(entry => palette![entry * 4 + 3] === 255);
  return true;
}

/** The EPIC-order payload for one texture. */
export function convert(texture: PortableTexture, options: BakeOptions = {}): NativePixels {
  const { pixels } = texture;
  const count = texture.width * texture.height;
  const source = new DataView(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  if (texture.format === TEX_FORMAT.RGBA8 && options.opaque) {
    const [red, green, blue] = options.opaque;
    const payload = new Uint8Array(count * 2);
    const out = new DataView(payload.buffer);
    for (let index = 0; index < count; index++) {
      const at = index * 4;
      const alpha = pixels[at + 3]!;
      const inverse = 255 - alpha;
      out.setUint16(index * 2, rgb565(
        Math.round((pixels[at]! * alpha + red * inverse) / 255),
        Math.round((pixels[at + 1]! * alpha + green * inverse) / 255),
        Math.round((pixels[at + 2]! * alpha + blue * inverse) / 255)), true);
    }
    return { format: EPIC_RGB565, payload };
  }
  if (texture.format === TEX_FORMAT.RGBA8 && options.rgb888 && isOpaque(pixels)) {
    const payload = new Uint8Array(count * 3);
    for (let index = 0; index < count; index++) {
      payload[index * 3] = pixels[index * 4 + 2]!;
      payload[index * 3 + 1] = pixels[index * 4 + 1]!;
      payload[index * 3 + 2] = pixels[index * 4]!;
    }
    return { format: EPIC_RGB888, payload };
  }
  if (texture.format === TEX_FORMAT.RGBA8) {
    const payload = new Uint8Array(pixels); // slice() of a Buffer would share the caller's bytes
    for (let at = 0; at < payload.length; at += 4) [payload[at], payload[at + 2]] = [payload[at + 2]!, payload[at]!];
    return { format: EPIC_BGRA8888, payload };
  }
  if (texture.format === TEX_FORMAT.RGB565) {
    return { format: EPIC_RGB565, payload: new Uint8Array(pixels) };
  }
  if (texture.format === TEX_FORMAT.BGR565) {
    const payload = new Uint8Array(count * 2);
    const out = new DataView(payload.buffer);
    for (let index = 0; index < count; index++) {
      const value = source.getUint16(index * 2, true);
      out.setUint16(index * 2, ((value & 0x001f) << 11) | (value & 0x07e0) | ((value & 0xf800) >> 11), true);
    }
    return { format: EPIC_RGB565, payload };
  }
  if (texture.format === TEX_FORMAT.ABGR4444) {
    const payload = new Uint8Array(count * 4);
    for (let index = 0; index < count; index++) {
      const value = source.getUint16(index * 2, true);
      payload[index * 4] = ((value >> 8) & 0xf) * 17;
      payload[index * 4 + 1] = ((value >> 4) & 0xf) * 17;
      payload[index * 4 + 2] = (value & 0xf) * 17;
      payload[index * 4 + 3] = ((value >> 12) & 0xf) * 17;
    }
    return { format: EPIC_BGRA8888, payload };
  }
  const payload = new Uint8Array(PALETTE_BYTES + count);
  payload.set(texture.palette!, 0);
  for (let at = 0; at < PALETTE_BYTES; at += 4) [payload[at], payload[at + 2]] = [payload[at + 2]!, payload[at]!];
  payload.set(pixels, PALETTE_BYTES);
  return { format: EPIC_L8, payload };
}

/** Whether a BGRA byte is what bit replication makes of its RGB565 bits; alpha always is. */
const survivesRgb565 = (value: number, at: number) => {
  const bits = [5, 6, 5, 8][at % 4]!;
  return ((value & (0xff00 >> bits)) | (value >> bits)) === value;
};

/** The EZIP stream that decodes to the strips of an RGB565, BGRA8888 or L8 payload. */
function compress({ format, payload }: NativePixels, width: number, height: number, strips: number): Uint8Array {
  const encode = (pixels: Uint8Array, layout: EzipLayout) => {
    const row = pixels.length / height;
    const piece = row / strips;
    const stacked = new Uint8Array(pixels.length);
    let at = 0;
    for (let x = 0; x < row; x += piece) {
      for (let from = x; from < pixels.length; from += row, at += piece) stacked.set(pixels.subarray(from, from + piece), at);
    }
    return encodeEzip(stacked, width / strips, height * strips, layout);
  };
  if (format === EPIC_RGB565) return encode(payload, "rgb565");
  let pixels = payload;
  if (format === EPIC_L8) {
    pixels = new Uint8Array(width * height * 4);
    payload.subarray(PALETTE_BYTES).forEach((entry, index) => pixels.set(payload.subarray(entry * 4, entry * 4 + 4), index * 4));
  }
  if (!isOpaque(pixels)) return encode(pixels, "argb8888");
  if (!pixels.every(survivesRgb565)) return encode(pixels.filter((_, at) => at % 4 !== 3), "rgb888");
  const short = new Uint8Array(width * height * 2);
  const out = new DataView(short.buffer);
  for (let at = 0; at < pixels.length; at += 4) out.setUint16(at / 2, rgb565(pixels[at + 2]!, pixels[at + 1]!, pixels[at]!), true);
  return encode(short, "rgb565");
}

const alignUp = (value: number) => Math.ceil(value / EPIC_ALIGN) * EPIC_ALIGN;

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/** The most strips an image can be cut into so that no column is split and EZIP holds the result. */
function stripsOf({ width, height, columns = 1 }: PortableTexture): number {
  let strips = Math.max(1, columns);
  while (columns % strips || width % strips || height * strips > EZIP_MAX_SIDE) strips--;
  return strips;
}

/** `converted`, or its EZIP stream if that takes less of the table. */
function choose(converted: NativePixels, texture: PortableTexture, options: BakeOptions): StoredPixels {
  if (options.raw || converted.format === EPIC_RGB888) return { ...converted, strips: 1 };
  const strips = stripsOf(texture);
  if (texture.width === strips || texture.height * strips === 1) return { ...converted, strips: 1 };
  const payload = compress(converted, texture.width, texture.height, strips);
  return alignUp(payload.length) < alignUp(converted.payload.length) ? { format: EPIC_EZIP, payload, strips } : { ...converted, strips: 1 };
}

/** A payload that shows its image cut into strips, one below the other. */
export interface StoredPixels extends NativePixels {
  readonly strips: number;
}

export interface BakedTexture extends StoredPixels {
  readonly source: bigint;
  readonly texture: PortableTexture;
  /** What `convert` made of the texture. */
  readonly converted: NativePixels;
}

/** The native texture table for every `ui:img.*` and `ui:sprite.*` entry of a pak. */
export function bakeEpicTable(pak: Uint8Array, options: BakeOptions = {}): { bytes: Uint8Array; images: number; entries: BakedTexture[] } {
  const bySource = new Map<bigint, PortableTexture>();
  let images = 0;
  for (const blob of unpack(pak)) {
    if (!/^ui:(img|sprite)\./.test(blob.key)) continue;
    images++;
    const texture = decodeImageEntry(blob.key, blob.data);
    const source = sourceDigest(texture);
    // Atlases that share an entry share its strips.
    const columns = gcd(texture.columns ?? 1, bySource.get(source)?.columns ?? 0);
    bySource.set(source, { ...texture, columns });
  }
  const entries = [...bySource].sort(([a], [b]) => (a < b ? -1 : 1)).map(([source, texture]): BakedTexture => {
    const converted = convert(texture, options);
    return { source, texture, converted, ...choose(converted, texture, options) };
  });
  if (entries.length > 0xffff) throw new Error(`${entries.length} textures exceed the table's u16 count`);
  let cursor = alignUp(EPIC_HEADER_SIZE + entries.length * EPIC_ENTRY_SIZE);
  const offsets = entries.map(entry => {
    const offset = cursor;
    cursor = alignUp(offset + entry.payload.length);
    return offset;
  });
  const bytes = new Uint8Array(cursor);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, EPIC_MAGIC, true);
  view.setUint16(4, EPIC_VERSION, true);
  view.setUint16(6, entries.length, true);
  view.setUint32(8, bytes.length, true);
  entries.forEach((entry, index) => {
    const at = EPIC_HEADER_SIZE + index * EPIC_ENTRY_SIZE;
    view.setBigUint64(at, entry.source, true);
    view.setUint32(at + 8, offsets[index]!, true);
    view.setUint32(at + 12, entry.payload.length, true);
    view.setUint16(at + 16, entry.texture.width / entry.strips, true);
    view.setUint16(at + 18, entry.texture.height * entry.strips, true);
    bytes[at + 20] = entry.format;
    bytes[at + 21] = sourceOpaque(entry.texture) ? EPIC_FLAG_OPAQUE : 0;
    view.setUint16(at + 22, entry.strips, true);
    bytes.set(entry.payload, offsets[index]!);
  });
  return { bytes, images, entries };
}

/** The pak section of a bundle. */
export function bundlePak(bytes: Uint8Array): Uint8Array {
  const pak = findSection(decodeBundle(bytes), BUNDLE_SECTION.pak);
  if (!pak) throw new Error("the bundle has no pak section");
  return pak;
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const flag = (name: string): boolean => {
    const at = args.indexOf("--" + name);
    if (at >= 0) args.splice(at, 1);
    return at >= 0;
  };
  const rgb888 = flag("rgb888");
  const raw = flag("raw");
  const take = (name: string): string | undefined => {
    const at = args.indexOf("--" + name);
    if (at < 0) return undefined;
    const value = args[at + 1];
    if (!value || value.startsWith("--")) throw new Error("--" + name + " requires a value");
    args.splice(at, 2);
    return value;
  };
  const bundle = take("bundle");
  const pakPath = take("pak");
  const out = take("out");
  const opaque = take("opaque");
  if (args.length || !out || (bundle === undefined) === (pakPath === undefined)) {
    throw new Error("usage: epic.ts (--bundle <app.pkb> | --pak <assets.pak>) --out <app.epic> [--opaque RRGGBB] [--rgb888] [--raw]");
  }
  const pak = bundle ? bundlePak(readFileSync(resolve(bundle))) : readFileSync(resolve(pakPath!));
  const baked = bakeEpicTable(pak, { opaque: opaque ? parseOpaque(opaque) : undefined, rgb888, raw });
  writeFileSync(resolve(out), baked.bytes);
  console.log(`epic: ${baked.images} image(s), ${baked.entries.length} distinct, ${baked.bytes.length} bytes -> ${out}`);
  const total = (all: readonly NativePixels[]) => all.reduce((sum, { payload }) => sum + payload.length, 0);
  const formats = ["RGB565", "BGRA8888", "L8", "RGB888"].flatMap((name, format) => {
    const group = baked.entries.filter(entry => entry.converted.format === format);
    if (!group.length) return [];
    const streams = group.filter(entry => entry.format === EPIC_EZIP).length;
    return `${name} ${total(group.map(entry => entry.converted))} -> ${total(group)} bytes (${streams} of ${group.length} EZIP)`;
  });
  if (formats.length) console.log(`epic: ${formats.join(", ")}`);
}
