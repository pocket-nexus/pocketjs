import { hasFeature } from "./platform.ts";
import { gray8, TEX_FORMAT } from "../../contracts/spec/spec.ts";
import { getOps, type HostOps } from "./host.ts";

/** A bounded, opaque 16-color image. Low nibble is the first pixel. */
export interface IndexedImage {
  width: number;
  height: number;
  pixels: string;
  /** Six RGB hex digits per entry, from one to sixteen entries. */
  palette: string;
}

/** Expands at most 4,096 pixels, including transparent power-of-two padding.
 * Call from a resource materializer with an explicit per-frame upload budget. */
export function uploadIndexedImage(image: IndexedImage, ops: Pick<HostOps, "uploadTexture"> = getOps()) {
  const { width, height, pixels, palette } = image;
  // A host with the native decode (the PSP's offload namespace) uploads the
  // 4 bpp stream as a CLUT texture in one pass; the JS expansion below is
  // the fallback for hosts without it.
  const native = (globalThis as unknown as { offload?: { uploadIndexedImage?: (p: string, w: number, h: number, pal: string) => number } }).offload?.uploadIndexedImage;
  if (native) {
    const handle = native(pixels, width, height, palette);
    if (handle >= 0) {
      let w = 8, h = 8;
      while (w < width) w *= 2;
      while (h < height) h *= 2;
      return { handle, width: w, height: h };
    }
    throw new Error("Indexed image upload failed");
  }
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width > 128 || height > 64 || width * height > 4096 ||
      typeof palette !== "string" || !/^(?:[\da-fA-F]{6}){1,16}$/.test(palette) ||
      typeof pixels !== "string" || pixels.length !== Math.ceil(Math.ceil(width * height / 2) / 3) * 4 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(pixels))
    throw new Error("Invalid indexed image");
  let w = 8, h = 8;
  while (w < width) w *= 2;
  while (h < height) h *= 2;
  const grayscale = hasFeature("display.grayscale");
  const padded = width !== w || height !== h;
  const bpp = grayscale ? (padded ? 2 : 1) : 4;
  const out = new Uint8Array(w * h * bpp), colors: number[] = [];
  for (let i = 0; i < palette.length; i += 6) {
    const rgb = parseInt(palette.slice(i, i + 6), 16);
    colors.push(grayscale ? gray8(rgb >> 16, (rgb >> 8) & 255, rgb & 255) : rgb);
  }
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let accumulator = 0, bits = 0, pixel = 0, bytes = 0;
  for (let i = 0; i < pixels.length && pixels[i] !== "="; i++) {
    accumulator = (accumulator << 6) | alphabet.indexOf(pixels[i]); bits += 6;
    if (bits < 8) continue;
    bits -= 8; const packed = (accumulator >> bits) & 255; bytes++;
    for (let shift = 0; shift <= 4 && pixel < width * height; shift += 4) {
      const index = (packed >> shift) & 15;
      if (index >= colors.length) throw new Error("Indexed image palette overflow");
      const color = colors[index], at = (Math.floor(pixel / width) * w + pixel % width) * bpp;
      if (grayscale) {
        out[at] = color;
        if (padded) out[at + 1] = 255;
      } else {
        out[at] = color >> 16; out[at + 1] = color >> 8; out[at + 2] = color; out[at + 3] = 255;
      }
      pixel++;
    }
  }
  if (bytes !== Math.ceil(width * height / 2)) throw new Error("Invalid indexed image length");
  const format = grayscale ? (padded ? TEX_FORMAT.GRAY_ALPHA8 : TEX_FORMAT.GRAY8) : TEX_FORMAT.RGBA8;
  const handle = ops.uploadTexture(out, w, h, format);
  if (handle < 0) throw new Error("Indexed image upload failed");
  return { handle, width: w, height: h };
}
