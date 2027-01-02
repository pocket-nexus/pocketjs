import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { POCKET_BINDING_GENERATION } from "../contracts/spec/binding-generation.ts";
import { encodeBundle } from "../contracts/spec/bundle.ts";
import { resolveAppPlan } from "../framework/compiler/app-plan.ts";
import { POCKET_PROFILES } from "../hosts/index.ts";
import { makeBundle } from "../tools/bundle.ts";
import { profileRegistry } from "../tools/profile-resolver.ts";
import {
  DSI_BUNDLE_CAPACITY,
  DSI_BUNDLE_HEADER_BYTES,
  DSI_BUNDLE_MAGIC,
  DSI_RUNTIME_FILE,
  DSI_RUNTIME_TARGET,
  repackDsi,
  writeBundleSlot,
} from "../tools/repack/dsi.ts";
import type { RepackInput } from "../tools/repack/shared/runtime.ts";
import { runtimeDirectory } from "./helpers/runtime-directory.ts";

const profile = POCKET_PROFILES["nintendo-dsi"];
const ROOT = join(import.meta.dir, "..");
const ID = "dev.pocket-nexus.studio.twenty48";
const MAGIC = new TextEncoder().encode(DSI_BUNDLE_MAGIC);
const SLOT_END = (at: number) => at + DSI_BUNDLE_HEADER_BYTES + DSI_BUNDLE_CAPACITY;

/** A ROM-shaped image: filler, then one slot laid out as platforms/dsi/bundle.c lays it out. */
function romWithSlot({ at = 4096, filler = 0x5a, capacity = DSI_BUNDLE_CAPACITY } = {}): Uint8Array {
  const rom = new Uint8Array(at + DSI_BUNDLE_HEADER_BYTES + capacity + 512).fill(filler);
  rom.set(MAGIC, at);
  new DataView(rom.buffer).setUint32(at + 8, capacity, true);
  return rom;
}

function bytes(length: number, seed = 1): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => (index * 31 + seed) & 0xff);
}

describe("writeBundleSlot", () => {
  test("writes the header and the bundle into the slot, and changes nothing else", () => {
    const at = 4096;
    const rom = romWithSlot({ at });
    const before = rom.slice();
    const bundle = bytes(1000);
    const out = writeBundleSlot(rom, bundle);

    expect(out.length).toBe(rom.length);
    expect(rom).toEqual(before); // the input is not modified
    expect(out.subarray(0, at)).toEqual(rom.subarray(0, at));
    expect(out.subarray(SLOT_END(at))).toEqual(rom.subarray(SLOT_END(at)));
    const view = new DataView(out.buffer);
    expect(out.subarray(at, at + 8)).toEqual(MAGIC);
    expect(view.getUint32(at + 8, true)).toBe(DSI_BUNDLE_CAPACITY);
    expect(view.getUint32(at + 12, true)).toBe(bundle.length);
    expect(out.subarray(at + DSI_BUNDLE_HEADER_BYTES, at + DSI_BUNDLE_HEADER_BYTES + bundle.length)).toEqual(bundle);
    // Past the bundle, the slot is zero: nothing from the filler or a previous bundle survives.
    expect(out.subarray(at + DSI_BUNDLE_HEADER_BYTES + bundle.length, SLOT_END(at)).every(byte => byte === 0)).toBe(true);
  });

  test("a second bundle replaces the first completely, including its tail", () => {
    const at = 64;
    const rom = romWithSlot({ at, filler: 0 });
    const first = writeBundleSlot(rom, bytes(9000, 7));
    const second = writeBundleSlot(first, bytes(10, 9));
    expect(new DataView(second.buffer).getUint32(at + 12, true)).toBe(10);
    expect(second.subarray(at + DSI_BUNDLE_HEADER_BYTES + 10, SLOT_END(at)).every(byte => byte === 0)).toBe(true);
  });

  test("a bundle of exactly the capacity fits", () => {
    const rom = romWithSlot();
    const out = writeBundleSlot(rom, bytes(DSI_BUNDLE_CAPACITY, 3));
    expect(new DataView(out.buffer).getUint32(4096 + 12, true)).toBe(DSI_BUNDLE_CAPACITY);
  });

  test("refuses an empty, oversized, or absent bundle", () => {
    const rom = romWithSlot();
    expect(() => writeBundleSlot(rom, new Uint8Array(0))).toThrow("the bundle is empty");
    expect(() => writeBundleSlot(rom, bytes(DSI_BUNDLE_CAPACITY + 1))).toThrow("the ROM's slot holds");
  });

  test("refuses a ROM without exactly one slot", () => {
    const none = new Uint8Array(8192).fill(0x5a);
    expect(() => writeBundleSlot(none, bytes(8))).toThrow("the ROM has 0 bundle slots");
    const twice = romWithSlot();
    twice.set(MAGIC, 100);
    expect(() => writeBundleSlot(twice, bytes(8))).toThrow("the ROM has 2 bundle slots");
  });

  test("refuses a slot of another capacity and a truncated slot", () => {
    expect(() => writeBundleSlot(romWithSlot({ capacity: 1024 }), bytes(8)))
      .toThrow("another capacity");
    const short = romWithSlot();
    expect(() => writeBundleSlot(short.subarray(0, 4096 + DSI_BUNDLE_HEADER_BYTES + 1000), bytes(8)))
      .toThrow("truncated");
  });
});

describe("the slot's layout is one contract", () => {
  test("platforms/dsi/bundle.h and tools/repack/dsi.ts name the same magic, capacity and header size", () => {
    const header = readFileSync(join(ROOT, "platforms/dsi/bundle.h"), "utf8");
    const define = (name: string) => header.match(new RegExp(`#define ${name}\\s+(.+)`))?.[1]?.trim();
    expect(define("POCKET_DSI_BUNDLE_MAGIC")).toBe(`"${DSI_BUNDLE_MAGIC}"`);
    expect(define("POCKET_DSI_BUNDLE_CAPACITY")).toBe(`(${DSI_BUNDLE_CAPACITY / 1024}u * 1024u)`);
    expect(define("POCKET_DSI_BUNDLE_HEADER_BYTES")).toBe(`${DSI_BUNDLE_HEADER_BYTES}u`);
  });

  test("the bundle slot's C struct places the bytes after the 16-byte header", () => {
    const source = readFileSync(join(ROOT, "platforms/dsi/bundle.c"), "utf8");
    // magic[8] + capacity + length is 16 bytes; the bundle bytes follow them.
    expect(source).toContain("char magic[8];");
    expect(source).toContain("uint32_t capacity;");
    expect(source).toContain("uint32_t length;");
    expect(source).toContain("uint8_t bytes[POCKET_DSI_BUNDLE_CAPACITY];");
  });
});

describe("repackDsi", () => {
  const app = () => ({
    id: ID,
    title: "Twenty48",
    version: "0.1.0",
    entry: "main.tsx",
    output: "twenty48",
    framework: "solid",
    viewport: { fixed: { logical: [256, 192], presentation: "native" } },
    surfaces: { auxiliary: { fixed: { logical: [256, 192], presentation: "native" } } },
    features: ["text.glyphs.baked", "display.auxiliary", "input.buttons"],
  });

  function bundleFor(): Uint8Array {
    const resolution = resolveAppPlan(app(), { target: profile.id }, profileRegistry(profile));
    if (!resolution.ok) throw new Error(JSON.stringify(resolution.diagnostics));
    return encodeBundle(makeBundle({
      plan: resolution.plan,
      js: new TextEncoder().encode("globalThis.frame = () => {};"),
      pak: new Uint8Array([1, 2, 3, 4]),
    }));
  }

  /** The generic runtime's ROM: the slot, and the manifest that lists it. */
  function runtime(rom = romWithSlot()): Map<string, Uint8Array> {
    return runtimeDirectory(profile, new Map([[DSI_RUNTIME_FILE, rom]]), {
      target: DSI_RUNTIME_TARGET, hostAbi: POCKET_BINDING_GENERATION,
    });
  }

  function input(overrides: Partial<RepackInput> = {}): RepackInput {
    return {
      runtime: runtime(),
      bundle: bundleFor(),
      identity: { id: ID, title: "Twenty48", author: "Pocket Nexus", version: "0.1.0" },
      ...overrides,
    };
  }

  test("packs an application's bundle into the runtime's ROM", async () => {
    const request = input();
    const rom = request.runtime.get(DSI_RUNTIME_FILE)!;
    const out = await repackDsi(request);
    expect(out).toEqual(writeBundleSlot(rom, request.bundle));
    expect(out.length).toBe(rom.length);
  });

  test("refuses a runtime directory with no ROM", async () => {
    const files = runtimeDirectory(profile, new Map([["other.bin", new Uint8Array(4)]]), {
      target: DSI_RUNTIME_TARGET, hostAbi: POCKET_BINDING_GENERATION,
    });
    await expect(repackDsi(input({ runtime: files }))).rejects.toThrow("the runtime has no runtime.nds");
  });

  test("refuses a runtime built for another host", async () => {
    const files = runtimeDirectory(POCKET_PROFILES["3ds-runtime"], new Map([[DSI_RUNTIME_FILE, romWithSlot()]]), {
      target: "3ds-runtime", hostAbi: POCKET_BINDING_GENERATION,
    });
    await expect(repackDsi(input({ runtime: files }))).rejects.toThrow();
  });
});
