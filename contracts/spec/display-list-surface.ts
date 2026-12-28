// contracts/spec/display-list-surface.ts — DisplayList surface v2 contract (docs/DISPLAY_LIST_SURFACE.md).
//
// Shared wire, cache, and external-texture contract between `pocket-nexus/pocket-surf`
// (Ladybird `RecordedDisplayList` + `VisualContextTree` producer and `pocket-pdl2`
// native rasterizer) and Zero-WebView / Zero-Wayland PocketJS hosts such as
// `omarchy-pocket-host`.
//
// `SURFACE_DISPLAY_LIST_V2_CAPABILITY` is a host-defined capability id under the
// rule in `contracts/spec/capabilities.ts`: product hosts that bind the native
// `<RemoteSurface protocol="pdl2">` decoder list `"surface.display_list.v2"` in
// their `pocket.host.json`, and full-stack applets declare it in
// `engine.capabilities.requires` (`pocket.app.json`) and plan admission facts
// without altering stock `POCKET_CAPABILITIES` or generated core bindings.

import type { FeatureId } from "./capabilities.ts";
import { DRIVER_ABI_CONSTANTS } from "./driver-abi.ts";
import { PSM } from "./spec.ts";

// ---------------------------------------------------------------------------
// Capability and stream transport identifiers
// ---------------------------------------------------------------------------

/** Host-defined capability advertised by Zero-WebView / Zero-Wayland hosts
 *  that decode and composite `PDLB-2` display-list streams natively. */
export const SURFACE_DISPLAY_LIST_V2_CAPABILITY = "surface.display_list.v2" as const satisfies FeatureId;

export type SurfaceDisplayListV2Capability = typeof SURFACE_DISPLAY_LIST_V2_CAPABILITY;

/** `<RemoteSurface protocol="pdl2">` stream protocol identifier. */
export const DISPLAY_LIST_SURFACE_PROTOCOL = "pdl2" as const;

/** Supported binary transports for `pdl2` surface streams:
 *  - `"unix-frame"`: length-framed local IPC over `POCKET_SERVICE_SOCKET`
 *  - `"pbst1"`: loss-resilient 1200-byte MTU datagrams with CRC-32 and selective NACK */
export const DISPLAY_LIST_SURFACE_TRANSPORTS = ["pbst1", "unix-frame"] as const;

export type DisplayListSurfaceTransport = (typeof DISPLAY_LIST_SURFACE_TRANSPORTS)[number];

// ---------------------------------------------------------------------------
// PDLB-2 16-byte frame header & PBST-1 CH_SCENE peek compatibility
// ---------------------------------------------------------------------------
//
// Every integer is little-endian:
//   off 0   u32  magic       = 0x324c4450 ("PDL2" LE: 'P'=0x50, 'D'=0x44, 'L'=0x4c, '2'=0x32)
//   off 4   u8   version     = 2
//   off 5   u8   packetType  = 0 (full keyframe) | 1 (chunk-delta referencing baseRev)
//   off 6   u16  flags       = bit 0 loading, bit 1 canGoBack, bit 2 canGoForward; bits 3..15 = 0
//   off 8   u32  rev         = positive monotonic scene revision (>= 1)
//   off 12  u32  baseRev     = 0 for standalone keyframe, or prior applied rev (< rev)
//
// Offsets 5 (`packetType`), 8 (`rev`), and 12 (`baseRev`) align byte-for-byte
// with `PBST-1` (`0x54534250`) `CH_SCENE` transport peek inspection so a
// relay or client endpoint detects revision gaps before full payload decode.

export const PDLB2_MAGIC = 0x324c4450; // "PDL2" as LE u32
export const PDLB2_VERSION = 2;
export const PDLB2_HEADER_BYTES = 16;

export const PDLB2_PACKET_TYPE = {
  /** Self-contained scene frame; every `ChunkId` in `chunkOrder` is carried in `transmittedChunks`. */
  keyframe: 0,
  /** Incremental scene frame whose `chunkOrder` reuses chunks retained at `baseRev`. */
  chunkDelta: 1,
} as const;

export type Pdlb2PacketType = (typeof PDLB2_PACKET_TYPE)[keyof typeof PDLB2_PACKET_TYPE];

export const PDLB2_FLAG = {
  loading: 1 << 0,
  canGoBack: 1 << 1,
  canGoForward: 1 << 2,
} as const;

export const PDLB2_FLAGS_MASK =
  PDLB2_FLAG.loading | PDLB2_FLAG.canGoBack | PDLB2_FLAG.canGoForward;

export const PDLB2_HEADER_LAYOUT = {
  magic: 0,
  version: 4,
  packetType: 5,
  flags: 6,
  rev: 8,
  baseRev: 12,
} as const;

export const PBST1_MAGIC = 0x54534250; // "PBST" as LE u32
export const PBST1_VERSION = 1;
export const PBST1_HEADER_BYTES = 20;

export const PBST1_CHANNEL = {
  control: 0,
  scene: 1,
  asset: 2,
} as const;

/** Fixed byte offsets inspected by `PBST-1` on reassembled `CH_SCENE` payloads. */
export const PBST1_SCENE_PEEK_LAYOUT = {
  packetType: 5,
  rev: 8,
  baseRev: 12,
  minBytes: 16,
} as const;

export interface Pdlb2FrameFlags {
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
}

export interface Pdlb2FrameHeader {
  readonly magic: typeof PDLB2_MAGIC;
  readonly version: typeof PDLB2_VERSION;
  readonly packetType: Pdlb2PacketType;
  readonly flags: number;
  readonly decodedFlags: Pdlb2FrameFlags;
  readonly rev: number;
  readonly baseRev: number;
}

export interface Pdlb2HeaderInput {
  readonly packetType: Pdlb2PacketType;
  readonly rev: number;
  readonly baseRev: number;
  readonly flags?: number | Partial<Pdlb2FrameFlags>;
}

export type Pdlb2HeaderErrorReason =
  | "truncated"
  | "bad_magic"
  | "unsupported_version"
  | "invalid_packet_type"
  | "invalid_flags"
  | "invalid_revision"
  | "invalid_base_rev";

export type Pdlb2HeaderPeekResult =
  | { readonly ok: true; readonly header: Pdlb2FrameHeader }
  | { readonly ok: false; readonly reason: Pdlb2HeaderErrorReason; readonly message: string };

export interface Pbst1ScenePeek {
  readonly magic: number;
  readonly version: number;
  readonly packetType: number;
  readonly rev: number;
  readonly baseRev: number;
}

function isUint32(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 0xffff_ffff;
}

function resolveFlagsBits(flags: Pdlb2HeaderInput["flags"]): number {
  if (flags === undefined) return 0;
  if (typeof flags === "number") return flags;
  return (
    (flags.loading ? PDLB2_FLAG.loading : 0) |
    (flags.canGoBack ? PDLB2_FLAG.canGoBack : 0) |
    (flags.canGoForward ? PDLB2_FLAG.canGoForward : 0)
  );
}

/** Transport-level `PBST-1` `CH_SCENE` peek reading offsets 5, 8, and 12 without
 *  full frame deserialization. Returns `null` when fewer than 16 bytes are present. */
export function peekPbst1SceneHeader(bytes: Uint8Array): Pbst1ScenePeek | null {
  if (bytes.byteLength < PBST1_SCENE_PEEK_LAYOUT.minBytes) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    magic: view.getUint32(0, true),
    version: view.getUint8(4),
    packetType: view.getUint8(PBST1_SCENE_PEEK_LAYOUT.packetType),
    rev: view.getUint32(PBST1_SCENE_PEEK_LAYOUT.rev, true),
    baseRev: view.getUint32(PBST1_SCENE_PEEK_LAYOUT.baseRev, true),
  };
}

/** Non-throwing 16-byte `PDLB-2` frame header peek and validator. */
export function peekPdlb2Header(bytes: Uint8Array): Pdlb2HeaderPeekResult {
  if (bytes.byteLength < PDLB2_HEADER_BYTES) {
    return {
      ok: false,
      reason: "truncated",
      message: `pdlb2: expected at least ${PDLB2_HEADER_BYTES} bytes, got ${bytes.byteLength}`,
    };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(PDLB2_HEADER_LAYOUT.magic, true);
  if (magic !== PDLB2_MAGIC) {
    return {
      ok: false,
      reason: "bad_magic",
      message: `pdlb2: invalid magic 0x${magic.toString(16).padStart(8, "0")}`,
    };
  }
  const version = view.getUint8(PDLB2_HEADER_LAYOUT.version);
  if (version !== PDLB2_VERSION) {
    return {
      ok: false,
      reason: "unsupported_version",
      message: `pdlb2: unsupported version ${version}`,
    };
  }
  const packetType = view.getUint8(PDLB2_HEADER_LAYOUT.packetType);
  if (packetType !== PDLB2_PACKET_TYPE.keyframe && packetType !== PDLB2_PACKET_TYPE.chunkDelta) {
    return {
      ok: false,
      reason: "invalid_packet_type",
      message: `pdlb2: invalid packetType ${packetType}`,
    };
  }
  const flags = view.getUint16(PDLB2_HEADER_LAYOUT.flags, true);
  if ((flags & ~PDLB2_FLAGS_MASK) !== 0) {
    return {
      ok: false,
      reason: "invalid_flags",
      message: `pdlb2: unsupported reserved flags 0x${flags.toString(16)}`,
    };
  }
  const rev = view.getUint32(PDLB2_HEADER_LAYOUT.rev, true);
  if (rev === 0) {
    return {
      ok: false,
      reason: "invalid_revision",
      message: "pdlb2: frame rev must be >= 1",
    };
  }
  const baseRev = view.getUint32(PDLB2_HEADER_LAYOUT.baseRev, true);
  if (packetType === PDLB2_PACKET_TYPE.chunkDelta) {
    if (baseRev === 0 || baseRev >= rev) {
      return {
        ok: false,
        reason: "invalid_base_rev",
        message: `pdlb2: chunk-delta baseRev (${baseRev}) must satisfy 0 < baseRev < rev (${rev})`,
      };
    }
  } else if (baseRev >= rev) {
    return {
      ok: false,
      reason: "invalid_base_rev",
      message: `pdlb2: keyframe baseRev (${baseRev}) must be < rev (${rev})`,
    };
  }

  return {
    ok: true,
    header: {
      magic: PDLB2_MAGIC,
      version: PDLB2_VERSION,
      packetType,
      flags,
      decodedFlags: {
        loading: (flags & PDLB2_FLAG.loading) !== 0,
        canGoBack: (flags & PDLB2_FLAG.canGoBack) !== 0,
        canGoForward: (flags & PDLB2_FLAG.canGoForward) !== 0,
      },
      rev,
      baseRev,
    },
  };
}

/** Decode and validate the 16-byte `PDLB-2` header, throwing on malformed input. */
export function decodePdlb2Header(bytes: Uint8Array): Pdlb2FrameHeader {
  const result = peekPdlb2Header(bytes);
  if (!result.ok) throw new Error(result.message);
  return result.header;
}

/** Encode a validated 16-byte `PDLB-2` header. */
export function encodePdlb2Header(input: Pdlb2HeaderInput): Uint8Array {
  if (input.packetType !== PDLB2_PACKET_TYPE.keyframe && input.packetType !== PDLB2_PACKET_TYPE.chunkDelta) {
    throw new Error(`pdlb2: invalid packetType ${String(input.packetType)}`);
  }
  if (!isUint32(input.rev) || input.rev === 0) {
    throw new Error("pdlb2: frame rev must be a uint32 >= 1");
  }
  if (!isUint32(input.baseRev)) {
    throw new Error("pdlb2: frame baseRev must be a uint32");
  }
  const flags = resolveFlagsBits(input.flags);
  if (!Number.isInteger(flags) || flags < 0 || flags > 0xffff || (flags & ~PDLB2_FLAGS_MASK) !== 0) {
    throw new Error(`pdlb2: unsupported flags ${String(flags)}`);
  }
  const out = new Uint8Array(PDLB2_HEADER_BYTES);
  const view = new DataView(out.buffer);
  view.setUint32(PDLB2_HEADER_LAYOUT.magic, PDLB2_MAGIC, true);
  view.setUint8(PDLB2_HEADER_LAYOUT.version, PDLB2_VERSION);
  view.setUint8(PDLB2_HEADER_LAYOUT.packetType, input.packetType);
  view.setUint16(PDLB2_HEADER_LAYOUT.flags, flags, true);
  view.setUint32(PDLB2_HEADER_LAYOUT.rev, input.rev, true);
  view.setUint32(PDLB2_HEADER_LAYOUT.baseRev, input.baseRev, true);
  decodePdlb2Header(out);
  return out;
}

// ---------------------------------------------------------------------------
// Delta `baseRev` continuity & ACK-referenced recovery checks
// ---------------------------------------------------------------------------

export type Pdlb2ContinuityResult =
  | {
      readonly ok: true;
      readonly status: "apply_keyframe" | "apply_delta";
      readonly appliedRev: number;
      readonly nextAppliedRev: number;
    }
  | {
      readonly ok: false;
      readonly status: "stale";
      readonly appliedRev: number;
      readonly packetRev: number;
    }
  | {
      readonly ok: false;
      readonly status: "resync_required";
      readonly expectedBaseRev: number;
      readonly gotBaseRev: number;
      readonly packetRev: number;
      /** Diagnostic string matching `PBST-1` `resync_req.reason`. */
      readonly resyncReason: string;
    };

/** Validate revision continuity of an incoming `PDLB-2` header against the
 *  client's last applied scene revision (`0` before the initial keyframe). */
export function checkPdlb2Continuity(
  appliedRev: number,
  header: Pick<Pdlb2FrameHeader, "packetType" | "rev" | "baseRev">,
): Pdlb2ContinuityResult {
  if (!isUint32(appliedRev)) {
    throw new Error("pdlb2: appliedRev must be a uint32");
  }
  if (header.rev <= appliedRev) {
    return {
      ok: false,
      status: "stale",
      appliedRev,
      packetRev: header.rev,
    };
  }
  if (header.packetType === PDLB2_PACKET_TYPE.keyframe) {
    return {
      ok: true,
      status: "apply_keyframe",
      appliedRev,
      nextAppliedRev: header.rev,
    };
  }
  if (header.baseRev !== appliedRev) {
    return {
      ok: false,
      status: "resync_required",
      expectedBaseRev: appliedRev,
      gotBaseRev: header.baseRev,
      packetRev: header.rev,
      resyncReason: `gap_got_base_${header.baseRev}_have_${appliedRev}_target_${header.rev}`,
    };
  }
  return {
    ok: true,
    status: "apply_delta",
    appliedRev,
    nextAppliedRev: header.rev,
  };
}

// ---------------------------------------------------------------------------
// 128-bit `ChunkId` binary wire layout & content-addressed cache invariants
// ---------------------------------------------------------------------------
//
// Ladybird partitions `RecordedDisplayList` commands into content-addressed
// chunks keyed by 128-bit `foldhash` digests (32 lowercase hex chars).
//
// Wire encoding inside `chunkOrder` and `transmittedChunks`:
//   - Tag `1` (`raw128`): 1-byte tag `0x01` + 16 raw digest bytes (17 bytes total).
//     Unchanged chunks in a delta frame carry only this 17-byte reference in `chunkOrder`.
//   - Tag `0` (`internedString`): 1-byte tag `0x00` + unsigned LEB128 (`varu`) string-table
//     index (fallback for non-hex synthetic chunk identifiers).
//
// Retained cache invariants (`pdl-protocol.ts` & `crates/pocket-pdl2/src/protocol.rs`):
//   1. Immutability: a 128-bit `ChunkId` maps to an immutable command list across revisions.
//   2. Atomic resolution: a frame commits only when every `ChunkId` in `chunkOrder` resolves
//      from `prevCache ∪ transmittedChunks`; missing chunks abort without mutating `prevCache`.
//   3. Active-set pinning & bounded LRU/FIFO trim: when `cache.size > 512`, entries not in the
//      committed frame's `chunkOrder` are evicted down to `384` (at most `128` evicted per step);
//      active `chunkOrder` entries are never evicted.

export const PDLB2_CHUNK_ID_BITS = 128;
export const PDLB2_CHUNK_ID_BYTES = 16;
export const PDLB2_CHUNK_ID_HEX_LENGTH = 32;
export const PDLB2_CHUNK_ID_RAW_WIRE_BYTES = 1 + PDLB2_CHUNK_ID_BYTES; // 17 bytes

export const PDLB2_CHUNK_ID_TAG = {
  internedString: 0,
  raw128: 1,
} as const;

export type Pdlb2ChunkIdTag = (typeof PDLB2_CHUNK_ID_TAG)[keyof typeof PDLB2_CHUNK_ID_TAG];

export const PDLB2_CHUNK_CACHE_INVARIANTS = Object.freeze({
  chunkIdBits: PDLB2_CHUNK_ID_BITS,
  chunkIdBytes: PDLB2_CHUNK_ID_BYTES,
  chunkIdHexLength: PDLB2_CHUNK_ID_HEX_LENGTH,
  rawWireBytes: PDLB2_CHUNK_ID_RAW_WIRE_BYTES,
  maxEntries: 512,
  evictTargetEntries: 384,
  maxEvictBatch: 128,
});

const CANONICAL_CHUNK_ID_HEX_RE = /^[0-9a-f]{32}$/;

/** True when `chunkId` is a canonical 32-character lowercase hexadecimal 128-bit digest. */
export function isCanonicalChunkId(chunkId: string): boolean {
  return CANONICAL_CHUNK_ID_HEX_RE.test(chunkId);
}

/** Convert a canonical 32-char lowercase hex `ChunkId` into its 16 raw wire bytes. */
export function chunkIdHexToBytes(chunkId: string): Uint8Array {
  if (!isCanonicalChunkId(chunkId)) {
    throw new Error(`pdlb2: ChunkId must be 32 lowercase hex characters, got "${chunkId}"`);
  }
  const out = new Uint8Array(PDLB2_CHUNK_ID_BYTES);
  for (let i = 0; i < PDLB2_CHUNK_ID_BYTES; i++) {
    out[i] = Number.parseInt(chunkId.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Format 16 raw `ChunkId` bytes at `offset` into the canonical 32-char lowercase hex digest. */
export function chunkIdBytesToHex(bytes: Uint8Array, offset = 0): string {
  if (!Number.isInteger(offset) || offset < 0 || offset + PDLB2_CHUNK_ID_BYTES > bytes.byteLength) {
    throw new Error("pdlb2: truncated 128-bit ChunkId bytes");
  }
  let hex = "";
  for (let i = 0; i < PDLB2_CHUNK_ID_BYTES; i++) {
    hex += bytes[offset + i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

function encodeVaru32(value: number): Uint8Array {
  if (!isUint32(value)) throw new Error(`pdlb2: invalid varu32 ${String(value)}`);
  const bytes: number[] = [];
  let n = value >>> 0;
  while (n >= 0x80) {
    bytes.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  bytes.push(n);
  return new Uint8Array(bytes);
}

function decodeVaru32(bytes: Uint8Array, offset: number): { readonly value: number; readonly bytesRead: number } {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (true) {
    if (pos >= bytes.byteLength) throw new Error("pdlb2: truncated varu32");
    const byte = bytes[pos++]!;
    if (shift === 28 && (byte & 0xf0) !== 0) {
      throw new Error("pdlb2: varu32 overflow");
    }
    result = (result | ((byte & 0x7f) << shift)) >>> 0;
    if ((byte & 0x80) === 0) {
      return { value: result, bytesRead: pos - offset };
    }
    shift += 7;
  }
}

export interface Pdlb2DecodedChunkId {
  readonly tag: Pdlb2ChunkIdTag;
  readonly chunkId: string;
  readonly bytesRead: number;
  readonly stringIndex?: number;
}

/** Encode a `ChunkId` in `PDLB-2` wire layout: 17 bytes (`0x01` + 16 raw bytes)
 *  for canonical 128-bit hex digests, or `0x00` + `varu(stringIndex)` fallback. */
export function encodePdlb2ChunkIdWire(
  chunkId: string,
  internString?: (value: string) => number,
): Uint8Array {
  if (isCanonicalChunkId(chunkId)) {
    const out = new Uint8Array(PDLB2_CHUNK_ID_RAW_WIRE_BYTES);
    out[0] = PDLB2_CHUNK_ID_TAG.raw128;
    out.set(chunkIdHexToBytes(chunkId), 1);
    return out;
  }
  if (!internString) {
    throw new Error(`pdlb2: non-hex ChunkId "${chunkId}" requires a string-table interner`);
  }
  const index = internString(chunkId);
  const indexBytes = encodeVaru32(index);
  const out = new Uint8Array(1 + indexBytes.byteLength);
  out[0] = PDLB2_CHUNK_ID_TAG.internedString;
  out.set(indexBytes, 1);
  return out;
}

/** Decode a `PDLB-2` wire `ChunkId` starting at `offset`. */
export function decodePdlb2ChunkIdWire(
  bytes: Uint8Array,
  offset = 0,
  stringTable?: readonly string[],
): Pdlb2DecodedChunkId {
  if (!Number.isInteger(offset) || offset < 0 || offset >= bytes.byteLength) {
    throw new Error("pdlb2: truncated ChunkId tag");
  }
  const tag = bytes[offset]!;
  if (tag === PDLB2_CHUNK_ID_TAG.raw128) {
    return {
      tag: PDLB2_CHUNK_ID_TAG.raw128,
      chunkId: chunkIdBytesToHex(bytes, offset + 1),
      bytesRead: PDLB2_CHUNK_ID_RAW_WIRE_BYTES,
    };
  }
  if (tag === PDLB2_CHUNK_ID_TAG.internedString) {
    const { value: stringIndex, bytesRead } = decodeVaru32(bytes, offset + 1);
    if (!stringTable || stringIndex >= stringTable.length) {
      throw new Error(`pdlb2: ChunkId string index ${stringIndex} out of bounds`);
    }
    return {
      tag: PDLB2_CHUNK_ID_TAG.internedString,
      chunkId: stringTable[stringIndex]!,
      bytesRead: 1 + bytesRead,
      stringIndex,
    };
  }
  throw new Error(`pdlb2: invalid ChunkId wire tag ${tag}`);
}

export type Pdlb2ChunkCacheStepResult =
  | {
      readonly ok: true;
      readonly retainedChunkIds: string[];
      readonly evictedChunkIds: string[];
      readonly reusedChunks: number;
    }
  | {
      readonly ok: false;
      readonly missingChunks: string[];
    };

/** Enforce atomic `chunkOrder` resolution, active-set pinning, and bounded
 *  `512 -> 384` cache eviction over ordered retained `ChunkId`s. */
export function reconcilePdlb2ChunkCache(
  cachedIds: Iterable<string>,
  chunkOrder: readonly string[],
  transmittedChunkIds: Iterable<string>,
): Pdlb2ChunkCacheStepResult {
  const prior = new Set(cachedIds);
  const next = new Set(prior);
  const transmitted = new Set(transmittedChunkIds);
  for (const id of transmitted) next.add(id);

  const missingChunks = chunkOrder.filter((id) => !next.has(id));
  if (missingChunks.length > 0) {
    return { ok: false, missingChunks };
  }

  const reusedChunks = chunkOrder.filter((id) => prior.has(id) && !transmitted.has(id)).length;
  const evictedChunkIds: string[] = [];
  if (next.size > PDLB2_CHUNK_CACHE_INVARIANTS.maxEntries) {
    const active = new Set(chunkOrder);
    for (const id of next) {
      if (
        !active.has(id) &&
        next.size > PDLB2_CHUNK_CACHE_INVARIANTS.evictTargetEntries &&
        evictedChunkIds.length < PDLB2_CHUNK_CACHE_INVARIANTS.maxEvictBatch
      ) {
        next.delete(id);
        evictedChunkIds.push(id);
      }
    }
  }

  return {
    ok: true,
    retainedChunkIds: [...next],
    evictedChunkIds,
    reusedChunks,
  };
}

// ---------------------------------------------------------------------------
// External texture pixel formats (`RGBA8888` & `PSM_5650` `RGB565`)
// ---------------------------------------------------------------------------
//
// `pocket-pdl2` rasterizes retained `PDL-2` scenes directly into host-owned
// pixel buffers without Wayland or an HTML `<canvas>`, then uploads or blits
// them into PocketJS renderers (`omarchy-pocket-host` GLES / CPU targets):
//   - `RGBA8888` (`PSM.PSM_8888`, `POCKET_PIXEL_FORMAT_RGBA8888`): 4 bytes/px,
//     `[R, G, B, A]` byte order (`0xAABBGGRR` LE u32), full alpha compositing
//     and `CH_ASSET` raster image tile format.
//   - `RGB565` (`PSM.PSM_5650`, `POCKET_PIXEL_FORMAT_RGB565`): 2 bytes/px,
//     16-bit opaque surface format (`PSM_5650` LE u16 `B5:G6:R5`: bits 0..4 = R5,
//     bits 5..10 = G6, bits 11..15 = B5), halving bandwidth on memory-constrained
//     handhelds (such as RK3568 / RG DS Plus).

export const DISPLAY_LIST_SURFACE_PIXEL_FORMAT = {
  rgba8888: "rgba8888",
  rgb565: "rgb565",
} as const;

export type DisplayListSurfacePixelFormatId =
  (typeof DISPLAY_LIST_SURFACE_PIXEL_FORMAT)[keyof typeof DISPLAY_LIST_SURFACE_PIXEL_FORMAT];

export interface DisplayListSurfaceTextureFormatSpec {
  readonly id: DisplayListSurfacePixelFormatId;
  /** Core DrawList texture `PSM` code (`contracts/spec/spec.ts`). */
  readonly psm: (typeof PSM)["PSM_8888"] | (typeof PSM)["PSM_5650"];
  /** Driver ABI `PocketSurface.pixel_format` constant (`contracts/spec/driver-abi.ts`). */
  readonly driverPixelFormat: number;
  readonly bytesPerPixel: 2 | 4;
  readonly hasAlpha: boolean;
  /** Little-endian bit/byte order matches `gfx/gles/pocket-gles/src/pixels.rs`. */
  readonly layout: "R8:G8:B8:A8" | "B5:G6:R5";
}

export const DISPLAY_LIST_SURFACE_TEXTURES: Readonly<
  Record<DisplayListSurfacePixelFormatId, DisplayListSurfaceTextureFormatSpec>
> = Object.freeze({
  rgba8888: Object.freeze({
    id: "rgba8888",
    psm: PSM.PSM_8888,
    driverPixelFormat: DRIVER_ABI_CONSTANTS.POCKET_PIXEL_FORMAT_RGBA8888,
    bytesPerPixel: 4,
    hasAlpha: true,
    layout: "R8:G8:B8:A8",
  }),
  rgb565: Object.freeze({
    id: "rgb565",
    psm: PSM.PSM_5650,
    driverPixelFormat: DRIVER_ABI_CONSTANTS.POCKET_PIXEL_FORMAT_RGB565,
    bytesPerPixel: 2,
    hasAlpha: false,
    layout: "B5:G6:R5",
  }),
});

/** Compute the tight byte length (`width * height * bytesPerPixel`) of a
 *  rasterized `<RemoteSurface protocol="pdl2">` external texture buffer. */
export function displayListTextureByteLength(
  width: number,
  height: number,
  format: DisplayListSurfacePixelFormatId,
): number {
  const spec = DISPLAY_LIST_SURFACE_TEXTURES[format];
  if (!spec) throw new Error(`pdlb2: unsupported pixel format "${String(format)}"`);
  if (!Number.isInteger(width) || width < 1 || width > 16384 || !Number.isInteger(height) || height < 1 || height > 16384) {
    throw new Error(`pdlb2: invalid surface texture dimensions ${String(width)}x${String(height)}`);
  }
  return width * height * spec.bytesPerPixel;
}

/** Pack 8-bit `R, G, B` channels into one 16-bit `PSM_5650` (`B5:G6:R5` LE `u16`) texel. */
export function packPsm5650Texel(r: number, g: number, b: number): number {
  const r5 = ((r & 0xff) >> 3) & 0x1f;
  const g6 = ((g & 0xff) >> 2) & 0x3f;
  const b5 = ((b & 0xff) >> 3) & 0x1f;
  return (r5 | (g6 << 5) | (b5 << 11)) >>> 0;
}

/** Expand one 16-bit `PSM_5650` (`B5:G6:R5` LE `u16`) texel to `[R, G, B, 255]`,
 *  matching `gfx/gles/pocket-gles/src/pixels.rs`. */
export function unpackPsm5650Texel(texel: number): [number, number, number, 255] {
  const pixel = texel & 0xffff;
  const r5 = pixel & 0x1f;
  const g6 = (pixel >> 5) & 0x3f;
  const b5 = (pixel >> 11) & 0x1f;
  return [
    (r5 << 3) | (r5 >> 2),
    (g6 << 2) | (g6 >> 4),
    (b5 << 3) | (b5 >> 2),
    255,
  ];
}
