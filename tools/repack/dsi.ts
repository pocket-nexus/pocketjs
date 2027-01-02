// tools/repack/dsi.ts — a Nintendo DSi ROM from the generic runtime (programs/dsi) and an
// application's bundle (`.pkb`).
//
// The generic runtime's ARM9 image carries an application bundle slot whose bundle is
// empty (platforms/dsi/bundle.c). This writes the bundle into that slot in place: the
// magic "PKBUNDL1", the slot's capacity and the bundle's length (little-endian u32),
// then the bundle bytes, zero-filled to the capacity. The slot is read-only data in
// the ARM9 image, so every other byte of the ROM is unchanged. The ROM header's CRC
// covers only the header, which this does not touch.
//
// platforms/dsi/bundle.h names the same layout; tests/repack-dsi.test.ts holds the
// constants of both files to agree.

import { admitRepackBundle, checkIdentity, readRuntime, type RepackInput } from "./shared/runtime.ts";

/** dist/runtime/nintendo-dsi/ */
export const DSI_RUNTIME_TARGET = "nintendo-dsi";
/** The generic runtime's ROM inside that directory. */
export const DSI_RUNTIME_FILE = "runtime.nds";
export const DSI_BUNDLE_MAGIC = "PKBUNDL1";
export const DSI_BUNDLE_CAPACITY = 512 * 1024;
export const DSI_BUNDLE_HEADER_BYTES = 16;
/** The DSi's primary and auxiliary screens, which the host's profile declares. */
const DSI_VIEWPORT = [256, 192] as const;

function findAll(haystack: Uint8Array, needle: Uint8Array): number[] {
  const found: number[] = [];
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    found.push(i);
  }
  return found;
}

/**
 * The ROM with `bundle` written into its slot. Refuses a ROM without exactly one slot,
 * a slot of another capacity, and a bundle that is empty or larger than the slot.
 */
export function writeBundleSlot(rom: Uint8Array, bundle: Uint8Array): Uint8Array {
  if (bundle.length === 0) throw new Error("repack dsi: the bundle is empty");
  if (bundle.length > DSI_BUNDLE_CAPACITY) {
    throw new Error(`repack dsi: the bundle is ${bundle.length} bytes; the ROM's slot holds ${DSI_BUNDLE_CAPACITY}`);
  }
  const found = findAll(rom, new TextEncoder().encode(DSI_BUNDLE_MAGIC));
  if (found.length !== 1) throw new Error(`repack dsi: the ROM has ${found.length} bundle slots; expected one`);
  const at = found[0]!;
  if (at + DSI_BUNDLE_HEADER_BYTES > rom.length) throw new Error("repack dsi: the ROM's bundle slot is truncated");
  const capacity = new DataView(rom.buffer, rom.byteOffset, rom.byteLength).getUint32(at + 8, true);
  if (capacity !== DSI_BUNDLE_CAPACITY) {
    throw new Error(`repack dsi: the ROM's bundle slot has another capacity (${capacity}); this repack writes ${DSI_BUNDLE_CAPACITY}`);
  }
  const end = at + DSI_BUNDLE_HEADER_BYTES + DSI_BUNDLE_CAPACITY;
  if (end > rom.length) throw new Error("repack dsi: the ROM's bundle slot is truncated");
  const out = rom.slice();
  const view = new DataView(out.buffer);
  view.setUint32(at + 12, bundle.length, true);
  out.set(bundle, at + DSI_BUNDLE_HEADER_BYTES);
  out.fill(0, at + DSI_BUNDLE_HEADER_BYTES + bundle.length, end);
  return out;
}

/** The DSi ROM the generic runtime becomes for this application. */
export async function repackDsi(input: RepackInput): Promise<Uint8Array> {
  checkIdentity(input.identity);
  const runtime = await readRuntime(input.runtime, DSI_RUNTIME_TARGET);
  const rom = input.runtime.get(DSI_RUNTIME_FILE);
  if (!rom || !(DSI_RUNTIME_FILE in runtime.files)) {
    throw new Error(`repack dsi: the runtime has no ${DSI_RUNTIME_FILE}`);
  }
  // Admission refuses a plan that turns on a feature the runtime's host contract does not list.
  const bundle = await admitRepackBundle(input.bundle, runtime, input.identity);
  const viewport = bundle.plan.viewport as { logical?: number[]; rasterDensity?: number } | undefined;
  if (viewport?.logical?.[0] !== DSI_VIEWPORT[0] || viewport.logical[1] !== DSI_VIEWPORT[1] || viewport.rasterDensity !== 1) {
    throw new Error("repack dsi: the application's plan is not the DSi's 256x192 screen at density 1");
  }
  return writeBundleSlot(rom, bundle.bytes);
}
