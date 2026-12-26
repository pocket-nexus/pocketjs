# Display-list surface (PDLB-2)

**`contracts/spec/display-list-surface.ts` defines the capability identifier,
16-byte `PDLB-2` frame header, 128-bit `ChunkId` cache bounds, and external
texture formats for `surface.display_list.v2`.**

`pocket-nexus/pocket-surf` executes DOM, LibJS, CSS layout, and HarfBuzz glyph
shaping inside a headless Ladybird `WebContent` service and emits `PDLB-2`
binary packets containing content-addressed `RecordedDisplayList` chunks, a
`VisualContextTree` of spatial, scroll, clip, and opacity nodes, and a semantic
hit-region overlay. Zero-WebView and Zero-Wayland PocketJS hosts such as
`omarchy-pocket-host` decode and rasterize `PDLB-2` in Rust (`pocket-pdl2`)
into host-owned `RGBA8888` or `PSM_5650` (`RGB565`) pixel buffers. **No
`WAYLAND_DISPLAY`, `DISPLAY`, system WebView, or HTML `<canvas>` participates
in composition, and display-list bytes do not transit the QuickJS heap.**

## Host capability and admission

**`surface.display_list.v2` (`SURFACE_DISPLAY_LIST_V2_CAPABILITY`) is a
host-defined capability under the registry rule in
`contracts/spec/capabilities.ts`.** Stock `POCKET_CAPABILITIES` and generated
core bindings remain unchanged. A product host that links `pocket-pdl2` lists
`"surface.display_list.v2"` in its `pocket.host.json` `capabilities` array.
Full-stack packages (`pocket.app.json`) declare `"surface.display_list.v2"` in
`engine.capabilities.requires` and carry `"surface.display_list.v2": true` in
their resolved plan `features`. `admitPlan` (`contracts/spec/admission.ts`)
admits the package when the target host contract includes
`"surface.display_list.v2"` and rejects it with `capability
surface.display_list.v2` on hosts without the decoder.

## `<RemoteSurface protocol="pdl2">` pairing

A browser or remote-document application splits window chrome and document
composition across two planes:

1. **Guest control plane (`@pocketjs/framework/*` + `solid-js`).** The QuickJS
   guest owns the window frame, tab strip, omnibox, status telemetry, and
   dual-screen keyboard or trackpad controls through `pocketjs-core` and
   `taffy`. Navigation commands, history actions, and committed input strings
   travel over the service HTTP channel (`/web/*`).
2. **Host surface stream (`protocol="pdl2"`).** `<RemoteSurface>` reserves a
   layout aperture in the retained UI tree and binds that rectangle in the Rust
   host to the service's `/_stream/viewport` binary stream. When the headless
   Ladybird OCI rootfs runs on the device (`bwrap` on Linux KMS/DRM or `proot`
   on Android EGL, with `WAYLAND_DISPLAY` unset), frames travel over
   `POCKET_SERVICE_SOCKET` (`transport: "unix-frame"`). When `placement: "auto"`
   routes the service to a paired `pocket-hub` on memory-constrained devices
   such as the 953 MB RG DS Plus, the stream switches to `PBST-1` 1,200-byte
   MTU datagrams (`transport: "pbst1"`) with no guest code changes.

```tsx
import { createSignal, Show } from "solid-js";
import { Focusable, Screen, Text, View } from "@pocketjs/framework/components";

export interface RemoteSurfaceHit {
  readonly domId: number;
  readonly role: "link" | "searchbox" | "textbox" | "button" | "tab";
  readonly href: string;
  readonly value: string;
}

export interface RemoteSurfaceProps {
  readonly service: string;
  readonly stream: string;
  readonly protocol: "pdl2";
  readonly class?: string;
  readonly onHit?: (hit: RemoteSurfaceHit) => void;
}

declare function RemoteSurface(props: RemoteSurfaceProps): ReturnType<typeof View>;

export function BrowserPane(props: { readonly tabId: () => string; readonly url: () => string }) {
  const [editing, setEditing] = createSignal(false);

  return (
    <Screen class="flex-col w-full h-full bg-slate-900">
      <View class="flex-row items-center justify-between h-[28] px-2 bg-slate-800">
        <Text class="text-xs text-slate-200">{props.url()}</Text>
        <Focusable class="px-2 py-1 rounded bg-slate-700" onPress={() => setEditing((v) => !v)}>
          <Text class="text-xs text-sky-300">Edit</Text>
        </Focusable>
      </View>
      <RemoteSurface
        class="grow w-full"
        service="web"
        stream={props.tabId()}
        protocol="pdl2"
        onHit={(hit) => {
          if (hit.role === "searchbox" || hit.role === "textbox") setEditing(true);
        }}
      />
      <Show when={editing()}>
        <View class="flex-row items-center h-[32] px-2 bg-slate-950">
          <Text class="text-xs text-slate-100">IME composer active</Text>
        </View>
      </Show>
    </Screen>
  );
}
```

**Scroll, pinch/stick vector zoom, and hit testing execute in 0 RTT inside the
Rust host.** `pocket-pdl2` mutates `PDLScrollNode` offsets within each
scroller's `[minOffset, maxOffset]` bounds, evaluates `sticky` and
`anchor_shift` spatial nodes, re-rasterizes TrueType/OpenType outlines and SVG
Bezier/arc paths at the target raster scale, and resolves pointer or touch hits
against `PDLHitRegion` records (`pdl2_player_hit_test_dom_id`). Window resize
or orientation rotation re-runs `taffy` on the guest chrome in the same frame
while requesting a new CSS viewport layout from `pocket-surf` in 1 RTT.

## 16-byte `PDLB-2` frame header and `PBST-1` peek compatibility

Every integer in the 16-byte `PDLB-2` frame header is little-endian:

| Offset | Size | Type | Field | Contract |
| --- | --- | --- | --- | --- |
| 0 | 4 | `u32` | `magic` | `0x324c4450` (ASCII `"PDL2"` in little-endian: `50 44 4c 32`) |
| 4 | 1 | `u8` | `version` | `2` (`PDLB2_VERSION`) |
| 5 | 1 | `u8` | `packetType` | `0` = full `keyframe`; `1` = `chunkDelta` referencing `baseRev` |
| 6 | 2 | `u16` | `flags` | Bit `0` `loading`, bit `1` `canGoBack`, bit `2` `canGoForward`; bits `3..15` must be `0` |
| 8 | 4 | `u32` | `rev` | Positive monotonic scene revision (`>= 1`) |
| 12 | 4 | `u32` | `baseRev` | `0` (or `< rev` when zero chunks were reused) for `keyframe`; `0 < baseRev < rev` for `chunkDelta` |

**Byte offsets `5` (`packetType`), `8` (`rev`), and `12` (`baseRev`) match the
`PBST-1` (`0x54534250`) `CH_SCENE` transport peek layout
(`PBST1_SCENE_PEEK_LAYOUT`).** When `PBST-1` reassembles 1,200-byte fragments on
`CH_SCENE` (channel `1`, after IEEE 802.3 CRC-32 verification), the endpoint
calls `peekPbst1SceneHeader` / `peekPdlb2Header` and `checkPdlb2Continuity`
before full scene deserialization:

- **`rev <= appliedRev` (`stale`)**: Duplicate or out-of-order older packet;
  dropped without regressing `appliedRev`.
- **`packetType === 0` (`apply_keyframe`)**: Self-contained scene; commits and
  advances `appliedRev` to `rev`.
- **`packetType === 1` and `baseRev === appliedRev` (`apply_delta`)**:
  Contiguous delta (or ACK-referenced recovery delta); resolves retained chunks
  and advances `appliedRev` to `rev`.
- **`packetType === 1` and `baseRev !== appliedRev` (`resync_required`)**:
  Revision gap detected; emits `resync_req` on `CH_CONTROL` (channel `0`) with
  reason `gap_got_base_<baseRev>_have_<appliedRev>_target_<rev>`. The
  `pocket-surf` gateway supersedes queued stale scenes and builds a direct
  delta from the client's `appliedRev` to the latest host revision.

## 128-bit `ChunkId` wire layout and cache invariants

Ladybird partitions `RecordedDisplayList` paint commands into content-addressed
chunks identified by 128-bit `foldhash` digests (`32` lowercase hexadecimal
characters matching `/^[0-9a-f]{32}$/`). On the `PDLB-2` wire, each `ChunkId`
entry in `chunkOrder` and `transmittedChunks` begins with a 1-byte tag:

| Tag | Name | Payload | Wire size |
| --- | --- | --- | --- |
| `0x01` | `raw128` | 16 raw digest bytes in hex byte order | **17 bytes** |
| `0x00` | `internedString` | Unsigned LEB128 (`varu`, at most 32 bits) index into the frame UTF-8 string table | 2–6 bytes (plus table entry) |

**An unchanged chunk in a `chunkDelta` frame transmits only its 17-byte
`raw128` reference in `chunkOrder` and omits its command list from
`transmittedChunks`.** `reconcilePdlb2ChunkCache` enforces three retained-cache
invariants shared by `pdl-protocol.ts` and `crates/pocket-pdl2/src/protocol.rs`:

1. **Digest immutability.** A 128-bit `ChunkId` names one immutable command
   sequence across revisions and back/forward history transitions.
2. **Atomic frame commit.** Every `ChunkId` in `chunkOrder` must exist in the
   union of the retained cache and `transmittedChunks`. Any missing `ChunkId`
   aborts the frame before mutating the retained scene or cache.
3. **Active-set pinning and bounded eviction.** **When retained entries exceed
   `512` (`maxEntries`), entries absent from the committed frame's `chunkOrder`
   are evicted in insertion order down to `384` (`evictTargetEntries`), bounded
   to `128` evictions per commit.** Chunks referenced by the active
   `chunkOrder` are pinned and cannot be evicted.

## External texture pixel formats

`pocket-pdl2` rasterizes the retained scene into a host buffer and uploads or
composites it as an external texture under one of two pixel formats pinned in
`DISPLAY_LIST_SURFACE_TEXTURES`:

| Format id | Core `PSM` (`spec.ts`) | Driver format (`driver-abi.ts`) | Bytes/px | Alpha | Memory layout |
| --- | --- | --- | --- | --- | --- |
| `rgba8888` | `PSM.PSM_8888` (`3`) | `POCKET_PIXEL_FORMAT_RGBA8888` (`1`) | `4` | Yes | `[R, G, B, A]` bytes (`0xAABBGGRR` little-endian `u32`) |
| `rgb565` | `PSM.PSM_5650` (`0`) | `POCKET_PIXEL_FORMAT_RGB565` (`0`) | `2` | No | Little-endian `u16` `B5:G6:R5` (`bits 0..4 = R5`, `bits 5..10 = G6`, `bits 11..15 = B5`) |

- **`rgba8888`** serves translucent surface apertures, `pdl2_player_render_rgba`
  GLES uploads (`GL_RGBA` / `GL_UNSIGNED_BYTE`), and progressive raster image
  tiles streamed on `PBST-1` `CH_ASSET` (channel `2`).
- **`rgb565` (`PSM_5650`)** halves surface memory bandwidth to **2 bytes per
  pixel** for opaque browser viewports on handhelds with tight DRAM or
  16-bit scanout paths, matching the `PSM_5650` bit unpacking in
  `gfx/gles/pocket-gles/src/pixels.rs`.

## Validation

Run the contract and surface specification checks from the repository root:

```sh
bun test tests/display-list-surface.test.ts
bun test tests/generated-contracts.test.ts
bun run contract
```
