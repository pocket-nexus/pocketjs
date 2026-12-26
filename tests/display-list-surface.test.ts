import { describe, expect, test } from "bun:test";
import { admissionHost, admitPlan } from "../contracts/spec/admission.ts";
import { POCKET_BINDING_GENERATION } from "../contracts/spec/binding-generation.ts";
import { POCKET_CAPABILITIES } from "../contracts/spec/capabilities.ts";
import {
  checkPdlb2Continuity,
  chunkIdBytesToHex,
  chunkIdHexToBytes,
  decodePdlb2ChunkIdWire,
  decodePdlb2Header,
  DISPLAY_LIST_SURFACE_PIXEL_FORMAT,
  DISPLAY_LIST_SURFACE_PROTOCOL,
  DISPLAY_LIST_SURFACE_TEXTURES,
  DISPLAY_LIST_SURFACE_TRANSPORTS,
  displayListTextureByteLength,
  encodePdlb2ChunkIdWire,
  encodePdlb2Header,
  isCanonicalChunkId,
  packPsm5650Texel,
  PBST1_MAGIC,
  PBST1_SCENE_PEEK_LAYOUT,
  PDLB2_CHUNK_CACHE_INVARIANTS,
  PDLB2_CHUNK_ID_BYTES,
  PDLB2_CHUNK_ID_RAW_WIRE_BYTES,
  PDLB2_CHUNK_ID_TAG,
  PDLB2_FLAG,
  PDLB2_HEADER_BYTES,
  PDLB2_HEADER_LAYOUT,
  PDLB2_MAGIC,
  PDLB2_PACKET_TYPE,
  PDLB2_VERSION,
  peekPbst1SceneHeader,
  peekPdlb2Header,
  reconcilePdlb2ChunkCache,
  SURFACE_DISPLAY_LIST_V2_CAPABILITY,
  unpackPsm5650Texel,
} from "../contracts/spec/display-list-surface.ts";
import { DRIVER_ABI_CONSTANTS } from "../contracts/spec/driver-abi.ts";
import { definePlatformContractRegistry, defineTargetRegistry } from "../contracts/spec/platforms.ts";
import type { PocketProfile } from "../contracts/spec/profile.ts";
import { PSM } from "../contracts/spec/spec.ts";
import { validatePlatformContractRegistry } from "../framework/compiler/app-plan.ts";
import { hashPocketProfile, validatePocketProfile } from "../framework/src/profile.ts";
import { targetProfile } from "../hosts/contract.ts";
import { POCKET_PROFILES } from "../hosts/index.ts";

const singleHostRegistry = (profile: PocketProfile) =>
  definePlatformContractRegistry(
    POCKET_CAPABILITIES,
    defineTargetRegistry({ [profile.id]: targetProfile(profile) }),
  );

describe("surface.display_list.v2 capability contract", () => {
  test("stays host-defined without mutating stock POCKET_CAPABILITIES", () => {
    expect(SURFACE_DISPLAY_LIST_V2_CAPABILITY).toBe("surface.display_list.v2");
    expect(DISPLAY_LIST_SURFACE_PROTOCOL).toBe("pdl2");
    expect(DISPLAY_LIST_SURFACE_TRANSPORTS).toEqual(["pbst1", "unix-frame"]);
    expect(POCKET_CAPABILITIES as readonly string[]).not.toContain(
      SURFACE_DISPLAY_LIST_V2_CAPABILITY,
    );

    const omarchyHost = {
      ...POCKET_PROFILES.psp,
      id: "omarchy-pocket-host",
      capabilities: [...POCKET_PROFILES.psp.capabilities, SURFACE_DISPLAY_LIST_V2_CAPABILITY],
    };

    expect(validatePocketProfile(omarchyHost).ok).toBe(true);
    expect(validatePlatformContractRegistry(singleHostRegistry(omarchyHost))).toEqual([]);

    const surfPlan = {
      animation: omarchyHost.display.animation,
      profile: { tickHz: 60 },
      viewport: {
        logical: [480, 272],
        presentation: "integer-fit",
        rasterDensity: omarchyHost.display.rasterDensity,
      },
      features: {
        "text.glyphs.baked": true,
        "input.buttons": true,
        [SURFACE_DISPLAY_LIST_V2_CAPABILITY]: true,
      },
    };

    const admittedOnOmarchy = admitPlan(
      admissionHost(omarchyHost, hashPocketProfile(omarchyHost)),
      POCKET_BINDING_GENERATION,
      surfPlan,
    );
    expect(admittedOnOmarchy).toEqual({
      ok: true,
      timing: { tickHz: 60, cadenceHz: 60 },
    });

    const rejectedOnStockPsp = admitPlan(
      admissionHost(POCKET_PROFILES.psp, hashPocketProfile(POCKET_PROFILES.psp)),
      POCKET_BINDING_GENERATION,
      surfPlan,
    );
    expect(rejectedOnStockPsp).toEqual({
      ok: false,
      items: ["capability"],
      capability: SURFACE_DISPLAY_LIST_V2_CAPABILITY,
    });
  });
});

describe("PDLB-2 16-byte frame header & PBST-1 offset compatibility", () => {
  test("pins offsets 5, 8, and 12 to PBST-1 CH_SCENE peek layout and round-trips", () => {
    expect(PDLB2_MAGIC).toBe(0x324c4450);
    expect(PDLB2_HEADER_BYTES).toBe(16);
    expect(PDLB2_HEADER_LAYOUT.packetType).toBe(PBST1_SCENE_PEEK_LAYOUT.packetType);
    expect(PDLB2_HEADER_LAYOUT.rev).toBe(PBST1_SCENE_PEEK_LAYOUT.rev);
    expect(PDLB2_HEADER_LAYOUT.baseRev).toBe(PBST1_SCENE_PEEK_LAYOUT.baseRev);
    expect(PBST1_SCENE_PEEK_LAYOUT).toEqual({
      packetType: 5,
      rev: 8,
      baseRev: 12,
      minBytes: 16,
    });

    const headerBytes = encodePdlb2Header({
      packetType: PDLB2_PACKET_TYPE.chunkDelta,
      rev: 42,
      baseRev: 41,
      flags: { loading: true, canGoBack: true, canGoForward: false },
    });
    expect(headerBytes.byteLength).toBe(16);
    // ASCII "PDL2" in little-endian at bytes 0..3
    expect([...headerBytes.subarray(0, 4)]).toEqual([0x50, 0x44, 0x4c, 0x32]);
    expect(headerBytes[4]).toBe(PDLB2_VERSION);
    expect(headerBytes[5]).toBe(PDLB2_PACKET_TYPE.chunkDelta);

    // Embed inside a sliced Uint8Array with non-zero byteOffset + trailing payload bytes
    const arena = new Uint8Array(64);
    arena.fill(0xaa);
    arena.set(headerBytes, 12);
    const frameSlice = arena.subarray(12, 12 + 28);

    const pbstPeek = peekPbst1SceneHeader(frameSlice);
    expect(pbstPeek).toEqual({
      magic: PDLB2_MAGIC,
      version: PDLB2_VERSION,
      packetType: PDLB2_PACKET_TYPE.chunkDelta,
      rev: 42,
      baseRev: 41,
    });
    expect(peekPbst1SceneHeader(frameSlice.subarray(0, 15))).toBeNull();

    const decoded = decodePdlb2Header(frameSlice);
    expect(decoded).toEqual({
      magic: PDLB2_MAGIC,
      version: PDLB2_VERSION,
      packetType: PDLB2_PACKET_TYPE.chunkDelta,
      flags: PDLB2_FLAG.loading | PDLB2_FLAG.canGoBack,
      decodedFlags: {
        loading: true,
        canGoBack: true,
        canGoForward: false,
      },
      rev: 42,
      baseRev: 41,
    });
  });

  test("accepts keyframes with baseRev = 0 or 0 < baseRev < rev when zero chunks were reused", () => {
    const initial = encodePdlb2Header({
      packetType: PDLB2_PACKET_TYPE.keyframe,
      rev: 1,
      baseRev: 0,
      flags: PDLB2_FLAG.canGoForward,
    });
    expect(decodePdlb2Header(initial).decodedFlags.canGoForward).toBe(true);

    const navigationKeyframe = encodePdlb2Header({
      packetType: PDLB2_PACKET_TYPE.keyframe,
      rev: 9,
      baseRev: 8,
    });
    const peeked = peekPdlb2Header(navigationKeyframe);
    expect(peeked.ok).toBe(true);
    if (peeked.ok) {
      expect(peeked.header.packetType).toBe(PDLB2_PACKET_TYPE.keyframe);
      expect(peeked.header.rev).toBe(9);
      expect(peeked.header.baseRev).toBe(8);
    }
  });

  test("rejects truncated, wrong-magic, bad-version, unknown-type, reserved-flag, and invalid-rev headers", () => {
    const valid = encodePdlb2Header({
      packetType: PDLB2_PACKET_TYPE.keyframe,
      rev: 3,
      baseRev: 0,
    });

    expect(peekPdlb2Header(new Uint8Array(0))).toMatchObject({ ok: false, reason: "truncated" });
    expect(peekPdlb2Header(valid.subarray(0, 15))).toMatchObject({ ok: false, reason: "truncated" });

    const badMagic = valid.slice();
    new DataView(badMagic.buffer).setUint32(0, PBST1_MAGIC, true);
    expect(peekPdlb2Header(badMagic)).toMatchObject({ ok: false, reason: "bad_magic" });

    const bigEndianMagic = valid.slice();
    new DataView(bigEndianMagic.buffer).setUint32(0, PDLB2_MAGIC, false);
    expect(peekPdlb2Header(bigEndianMagic)).toMatchObject({ ok: false, reason: "bad_magic" });

    const badVersion = valid.slice();
    badVersion[4] = 1;
    expect(peekPdlb2Header(badVersion)).toMatchObject({ ok: false, reason: "unsupported_version" });

    const badPacketType = valid.slice();
    badPacketType[5] = 2;
    expect(peekPdlb2Header(badPacketType)).toMatchObject({ ok: false, reason: "invalid_packet_type" });

    const badFlags = valid.slice();
    new DataView(badFlags.buffer).setUint16(6, 0x0008, true);
    expect(peekPdlb2Header(badFlags)).toMatchObject({ ok: false, reason: "invalid_flags" });

    const zeroRev = valid.slice();
    new DataView(zeroRev.buffer).setUint32(8, 0, true);
    expect(peekPdlb2Header(zeroRev)).toMatchObject({ ok: false, reason: "invalid_revision" });

    const deltaWithZeroBase = valid.slice();
    deltaWithZeroBase[5] = PDLB2_PACKET_TYPE.chunkDelta;
    new DataView(deltaWithZeroBase.buffer).setUint32(12, 0, true);
    expect(peekPdlb2Header(deltaWithZeroBase)).toMatchObject({ ok: false, reason: "invalid_base_rev" });

    const deltaWithEqualBase = valid.slice();
    deltaWithEqualBase[5] = PDLB2_PACKET_TYPE.chunkDelta;
    new DataView(deltaWithEqualBase.buffer).setUint32(12, 3, true);
    expect(peekPdlb2Header(deltaWithEqualBase)).toMatchObject({ ok: false, reason: "invalid_base_rev" });

    const keyframeWithFutureBase = valid.slice();
    new DataView(keyframeWithFutureBase.buffer).setUint32(12, 4, true);
    expect(peekPdlb2Header(keyframeWithFutureBase)).toMatchObject({
      ok: false,
      reason: "invalid_base_rev",
    });

    expect(() => decodePdlb2Header(badMagic)).toThrow("invalid magic");
    expect(() =>
      encodePdlb2Header({ packetType: PDLB2_PACKET_TYPE.chunkDelta, rev: 5, baseRev: 5 }),
    ).toThrow("baseRev");
  });
});

describe("PDLB-2 delta baseRev continuity and ACK-referenced recovery", () => {
  test("verifies initial keyframe, sequential deltas, gap detection, ACK-delta recovery, and stale suppression", () => {
    // 1. Delta arriving before any keyframe (appliedRev = 0) demands resync
    const prematureDelta = decodePdlb2Header(
      encodePdlb2Header({ packetType: PDLB2_PACKET_TYPE.chunkDelta, rev: 2, baseRev: 1 }),
    );
    expect(checkPdlb2Continuity(0, prematureDelta)).toEqual({
      ok: false,
      status: "resync_required",
      expectedBaseRev: 0,
      gotBaseRev: 1,
      packetRev: 2,
      resyncReason: "gap_got_base_1_have_0_target_2",
    });

    // 2. Initial keyframe applies cleanly (0 -> 1)
    const kf1 = decodePdlb2Header(
      encodePdlb2Header({ packetType: PDLB2_PACKET_TYPE.keyframe, rev: 1, baseRev: 0 }),
    );
    const step1 = checkPdlb2Continuity(0, kf1);
    expect(step1).toEqual({
      ok: true,
      status: "apply_keyframe",
      appliedRev: 0,
      nextAppliedRev: 1,
    });

    // 3. Contiguous delta (1 -> 2) applies cleanly
    const d2 = decodePdlb2Header(
      encodePdlb2Header({ packetType: PDLB2_PACKET_TYPE.chunkDelta, rev: 2, baseRev: 1 }),
    );
    expect(checkPdlb2Continuity(1, d2)).toEqual({
      ok: true,
      status: "apply_delta",
      appliedRev: 1,
      nextAppliedRev: 2,
    });

    // 4. Dropped frames 3..4: incoming delta (4 -> 5) triggers PBST-1 resync_req reason
    const d5Gap = decodePdlb2Header(
      encodePdlb2Header({ packetType: PDLB2_PACKET_TYPE.chunkDelta, rev: 5, baseRev: 4 }),
    );
    expect(checkPdlb2Continuity(2, d5Gap)).toEqual({
      ok: false,
      status: "resync_required",
      expectedBaseRev: 2,
      gotBaseRev: 4,
      packetRev: 5,
      resyncReason: "gap_got_base_4_have_2_target_5",
    });

    // 5. Host responds with ACK-referenced delta directly from clientAckedRev (2 -> 6)
    const d6Recovered = decodePdlb2Header(
      encodePdlb2Header({ packetType: PDLB2_PACKET_TYPE.chunkDelta, rev: 6, baseRev: 2 }),
    );
    expect(checkPdlb2Continuity(2, d6Recovered)).toEqual({
      ok: true,
      status: "apply_delta",
      appliedRev: 2,
      nextAppliedRev: 6,
    });

    // 6. Duplicate or out-of-order older revisions are marked stale without regressing state
    expect(checkPdlb2Continuity(6, d6Recovered)).toEqual({
      ok: false,
      status: "stale",
      appliedRev: 6,
      packetRev: 6,
    });
    expect(checkPdlb2Continuity(6, d2)).toEqual({
      ok: false,
      status: "stale",
      appliedRev: 6,
      packetRev: 2,
    });
  });
});

describe("128-bit ChunkId binary layout & content-addressed cache invariants", () => {
  test("encodes canonical 128-bit foldhash ChunkIds as 17-byte [0x01, ...16B] records", () => {
    const hex = "0123456789abcdefdeadbeefcafef00d";
    expect(isCanonicalChunkId(hex)).toBe(true);
    expect(isCanonicalChunkId("0123456789ABCDEFdeadbeefcafef00d")).toBe(false);
    expect(isCanonicalChunkId("0123456789abcdef")).toBe(false);
    expect(isCanonicalChunkId("0123456789abcdefdeadbeefcafef00g")).toBe(false);

    const raw = chunkIdHexToBytes(hex);
    expect(raw.byteLength).toBe(PDLB2_CHUNK_ID_BYTES);
    expect([...raw]).toEqual([
      0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef,
      0xde, 0xad, 0xbe, 0xef, 0xca, 0xfe, 0xf0, 0x0d,
    ]);
    expect(chunkIdBytesToHex(raw)).toBe(hex);

    const wire = encodePdlb2ChunkIdWire(hex);
    expect(wire.byteLength).toBe(PDLB2_CHUNK_ID_RAW_WIRE_BYTES);
    expect(wire.byteLength).toBe(17);
    expect(wire[0]).toBe(PDLB2_CHUNK_ID_TAG.raw128);

    // Decode from mid-buffer offset
    const padded = new Uint8Array(24);
    padded.set(wire, 5);
    expect(decodePdlb2ChunkIdWire(padded, 5)).toEqual({
      tag: PDLB2_CHUNK_ID_TAG.raw128,
      chunkId: hex,
      bytesRead: 17,
    });
  });

  test("supports tag-0 LEB128 string-table fallback and rejects malformed wire tags/varints", () => {
    const table: string[] = [""];
    const intern = (s: string): number => {
      while (table.length < 200) table.push(`pad-${table.length}`);
      table.push(s);
      return table.length - 1;
    };
    const wire = encodePdlb2ChunkIdWire("synthetic:header-chunk", intern);
    expect(wire[0]).toBe(PDLB2_CHUNK_ID_TAG.internedString);
    expect(wire.byteLength).toBe(3); // tag(1) + varu(200 -> 2 bytes)

    const decoded = decodePdlb2ChunkIdWire(wire, 0, table);
    expect(decoded).toEqual({
      tag: PDLB2_CHUNK_ID_TAG.internedString,
      chunkId: "synthetic:header-chunk",
      bytesRead: 3,
      stringIndex: 200,
    });

    expect(() => encodePdlb2ChunkIdWire("synthetic:no-interner")).toThrow("interner");
    expect(() => decodePdlb2ChunkIdWire(new Uint8Array([2, 0]))).toThrow("invalid ChunkId wire tag");
    expect(() => decodePdlb2ChunkIdWire(new Uint8Array([1, 0, 1, 2]))).toThrow("truncated");
    expect(() => decodePdlb2ChunkIdWire(new Uint8Array([0, 0x80]), 0, table)).toThrow("truncated varu32");
    expect(() =>
      decodePdlb2ChunkIdWire(new Uint8Array([0, 0x80, 0x80, 0x80, 0x80, 0x20]), 0, table),
    ).toThrow("varu32 overflow");
    expect(() => decodePdlb2ChunkIdWire(wire, 0, ["", "short"])).toThrow("out of bounds");
  });

  test("enforces atomic chunkOrder resolution, active pinning, and 512 -> 384 bounded eviction", () => {
    const makeId = (n: number) => n.toString(16).padStart(32, "0");

    // Atomic rejection when a referenced chunk is absent from cache U transmitted
    const prior = [makeId(1), makeId(2)];
    const missingStep = reconcilePdlb2ChunkCache(prior, [makeId(1), makeId(2), makeId(3)], []);
    expect(missingStep).toEqual({
      ok: false,
      missingChunks: [makeId(3)],
    });

    // Normal delta reuse accounting
    const validStep = reconcilePdlb2ChunkCache(prior, [makeId(1), makeId(2), makeId(3)], [makeId(3)]);
    expect(validStep).toEqual({
      ok: true,
      retainedChunkIds: [makeId(1), makeId(2), makeId(3)],
      evictedChunkIds: [],
      reusedChunks: 2,
    });

    // Overflow past 512 entries trims unreferenced entries to 384 while pinning active chunkOrder
    const initial510 = Array.from({ length: 510 }, (_, i) => makeId(i + 1));
    const pinnedOld = [makeId(1), makeId(2), makeId(3)];
    const newlyTransmitted = [makeId(600), makeId(601), makeId(602), makeId(603)];
    const activeOrder = [...pinnedOld, ...newlyTransmitted];

    const evictedStep = reconcilePdlb2ChunkCache(initial510, activeOrder, newlyTransmitted);
    expect(evictedStep.ok).toBe(true);
    if (evictedStep.ok) {
      // 510 + 4 = 514 > 512 -> evicts min(514 - 384, 128) = 128 unpinned entries -> 386 retained
      expect(evictedStep.evictedChunkIds).toHaveLength(PDLB2_CHUNK_CACHE_INVARIANTS.maxEvictBatch);
      expect(evictedStep.retainedChunkIds).toHaveLength(514 - 128);
      for (const activeId of activeOrder) {
        expect(evictedStep.retainedChunkIds).toContain(activeId);
        expect(evictedStep.evictedChunkIds).not.toContain(activeId);
      }
    }
  });
});

describe("external texture pixel formats (RGBA8888 & PSM_5650 RGB565)", () => {
  test("maps RGBA8888 and PSM_5650 RGB565 to core PSM and driver ABI pixel formats", () => {
    expect(DISPLAY_LIST_SURFACE_TEXTURES[DISPLAY_LIST_SURFACE_PIXEL_FORMAT.rgba8888]).toEqual({
      id: "rgba8888",
      psm: PSM.PSM_8888,
      driverPixelFormat: DRIVER_ABI_CONSTANTS.POCKET_PIXEL_FORMAT_RGBA8888,
      bytesPerPixel: 4,
      hasAlpha: true,
      layout: "R8:G8:B8:A8",
    });
    expect(DISPLAY_LIST_SURFACE_TEXTURES[DISPLAY_LIST_SURFACE_PIXEL_FORMAT.rgb565]).toEqual({
      id: "rgb565",
      psm: PSM.PSM_5650,
      driverPixelFormat: DRIVER_ABI_CONSTANTS.POCKET_PIXEL_FORMAT_RGB565,
      bytesPerPixel: 2,
      hasAlpha: false,
      layout: "B5:G6:R5",
    });

    expect(displayListTextureByteLength(402, 286, "rgba8888")).toBe(402 * 286 * 4);
    expect(displayListTextureByteLength(402, 286, "rgb565")).toBe(402 * 286 * 2);
    expect(() => displayListTextureByteLength(0, 240, "rgba8888")).toThrow("dimensions");

    // Verify PSM_5650 B5:G6:R5 bit order matches gfx/gles/pocket-gles/src/pixels.rs
    expect(packPsm5650Texel(255, 0, 0)).toBe(0x001f);
    expect(packPsm5650Texel(0, 255, 0)).toBe(0x07e0);
    expect(packPsm5650Texel(0, 0, 255)).toBe(0xf800);
    expect(unpackPsm5650Texel(0x001f)).toEqual([255, 0, 0, 255]);
    expect(unpackPsm5650Texel(0x07e0)).toEqual([0, 255, 0, 255]);
    expect(unpackPsm5650Texel(0xf800)).toEqual([0, 0, 255, 255]);
  });
});
