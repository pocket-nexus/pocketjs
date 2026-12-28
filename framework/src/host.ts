// Host binding layer — the JS side of the `ui.*` native contract (docs/DESIGN.md
// table, codes pinned in contracts/spec/spec.ts OP). Every op is SYNCHRONOUS; the
// renderer keeps a JS mirror tree so reconciler reads never cross this
// boundary.
//
// Two host kinds:
//   - "native":   QuickJS on a framework-owned device runtime — the native
//                 bin installs a `globalThis.ui` namespace. NON-strict:
//                 unknown classes/textures bump a counter instead of throwing
//                 (a crash on hardware is worse than a missing style).
//   - "injected": web/wasm/Bun-test hosts pass their own HostOps object into
//                 render(). Strict: unknown classes/textures throw loudly.

import {
  abgr,
  PROP_VALUE_KIND,
  TEX_FORMAT,
  VALUE_KIND,
  type PropName,
  type TexFormat,
} from "../../contracts/spec/spec.ts";
export { TEX_FORMAT, type TexFormat };
import type { AxisDelta } from "./relative-axis.ts";
import type { MotionState } from "./motion.ts";
import type { TextEventRecord } from "./text-input.ts";
import type { PointerRecord } from "./pointer.ts";
import { POCKET_BINDING_GENERATION } from "../../contracts/spec/binding-generation.ts";

// Replaced by tools/build.ts. A raw bundle has no target restriction but uses
// the same generated UI binding as a manifest-driven bundle.
declare const __POCKET_TARGET__: string;
declare const __POCKET_HOST_ABI__: number;
// Replaced by tools/build.ts in EVERY build (default 60, `--hz` declares
// another). Read at call time, not module time, so tests can exercise the
// non-60 paths through a globalThis stand-in — a bundler define replaces the
// identifier with a literal either way.
declare const __POCKET_TICK_HZ__: number;

export interface BuildHostContract {
  readonly target: string;
  readonly hostAbi: number;
}

/** The `ui.*` op surface. Node ids are generation-tagged positive i32 values;
 *  node id 0 means "none" (anchor 0 = append, setFocus 0 = clear). Texture
 *  handles have operation-specific 0-based or generation-tagged contracts. */
export interface HostOps {
  /** type: spec NODE_TYPE (0 view, 1 text, 2 image) → node id. */
  createNode(type: number): number;
  /** Destroys the whole subtree; frees anim tracks; clears focus if inside. */
  destroyNode(id: number): void;
  /** DOM move semantics (attached child is unlinked first); anchor 0 = append. */
  insertBefore(parent: number, child: number, anchorOr0: number): void;
  /** Detaches but keeps the node alive (Solid may re-insert it this frame). */
  removeChild(parent: number, child: number): void;
  /** styleId from the compiled style table; STYLE_ID_NONE (-1) clears. */
  setStyle(id: number, styleId: number): void;
  /** propId: spec PROP. Colors/enums pass their u32 bits as a number. */
  setProp(id: number, propId: number, value: number): void;
  /**
   * Optional fast path for many direct property writes. `records` is a
   * little-endian Float64Array payload of repeated [nodeId, propId, value]
   * triples. Semantics are exactly repeated setProp calls, including
   * cancelling an animation on the same property.
   */
  setPropBatch?(records: ArrayBuffer): void;
  /** UTF-8 text; text nodes only. */
  setText(id: number, str: string): void;
  /** Solid universal calls this on reactive text updates. */
  replaceText(id: number, str: string): void;
  /** pow2 dims ≤ 512; format: spec TEX_FORMAT. Returns a texture handle. */
  uploadTexture(buf: Uint8Array, w: number, h: number, format: number): number;
  /** texHandle < 0 clears the image (handles are 0-based: 0 is a real one). */
  setImage(id: number, texHandle: number): void;
  /**
   * Bind an animated sprite atlas to an image node: `atlas` is an uploaded
   * texture (a `cols`-wide grid of `frames` cells); the core auto-plays it,
   * one cell every `step` vblanks. `frames <= 0` clears it. Zero per-frame JS.
   */
  setSprite(
    id: number,
    atlas: number,
    frames: number,
    cols: number,
    step: number,
  ): void;
  /**
   * Draw cells of the font atlas in slot `atlas` at explicit positions on a
   * node (spec op 65); framework/src/points.ts packs `records`. Optional:
   * hosts that predate the op draw no points.
   */
  setPoints?(id: number, atlas: number, records: Uint8Array): void;
  /** from = current value; easing: spec ENUMS.Easing ordinal → animId. */
  animate(
    id: number,
    propId: number,
    to: number,
    durMs: number,
    easing: number,
    delayMs: number,
  ): number;
  cancelAnim(animId: number): void;
  /** Drain [[trackId, reason]] from core; reasons: ended=0, replaced=1, dropped=2. */
  takeAnimationCompletions?(): string;
  /** 0 clears focus. Applies the `focus:` style variant natively. */
  setFocus(idOr0: number): void;
  /** Set/clear the `active:` pressed variant natively (0/1 int; stale ids
   *  no-op). Optional: older hosts predate spec op 26 — pressed visuals
   *  degrade gracefully when absent. */
  setActive?(id: number, active: number): void;

  // -- virtual cursor ops (spec ops 27..29, input.cursor). Optional: hosts
  //    that predate them simply lack them and the cursor input layer
  //    (framework/src/input.ts) falls back to the classic d-pad focus model. ----------
  /** Topmost node id at a logical point (paint-order hit testing; pure
   *  layout containers pass through — see spec op 27). 0 = none. */
  hitTest?(x: number, y: number): number;
  /** Bounds-only twin of hitTest (spec op 42): pure layout containers CLAIM
   *  their box — the touch hit fact resolver's query form. The gesture layer
   *  only calls it when the host delivers no per-contact fact (frame() arg 4). */
  hitTestBounds?(x: number, y: number): number;
  /** The node under the pointer (spec op 62, input.pointer): it and its
   *  ancestors take their `hover:` variant; 0 clears. */
  setHover?(idOr0: number): void;
  /** The node's settled layout box (spec op 63): four LE f32, x and y
   *  relative to the parent, w, h; empty for a missing node. Cold path. */
  layoutOf?(id: number): ArrayBuffer | Uint8Array;
  /** Whether the host gave the core a system font pack (spec op 64): the
   *  framework's font slots then draw text in any script the pack covers, in
   *  the slot's own size, and a character it lacks as a box. */
  hasSystemFont?(): boolean;
  /** Auxiliary-surface twins (spec ops 45–46). Present with
   * display.auxiliary; coordinates belong to its logical viewport. */
  hitTestAuxiliary?(x: number, y: number): number;
  hitTestBoundsAuxiliary?(x: number, y: number): number;

  // -- 2D bodies (spec ops 52..56, ui.physics; contracts/spec/physics.ts).
  //    Present together or not at all; @pocketjs/framework/physics checks. ---
  /** Create a world, body, collider, zone or emitter from little-endian f64
   *  [key, value] pairs → handle, 0 when refused. */
  physicsCreate?(kind: number, params: ArrayBuffer): number;
  /** Apply little-endian f64 [handle, cmd, argc, arg*] command records. */
  physicsApply?(records: ArrayBuffer): void;
  /** Destroy a physics object; bodies and emitters release their views. */
  physicsDestroy?(handle: number): void;
  /** Drain the events the ticks since the last drain produced, as
   *  little-endian f64 records; undefined when there are none. */
  physicsEvents?(): ArrayBuffer | undefined;
  /** Picks and body state reads (PHYSICS_QUERY). */
  physicsQuery?(query: number, handle: number, a?: number, b?: number, c?: number, d?: number): number;
  /** Bind the cursor sprite: an uploaded texture drawn topmost every frame,
   *  offset by its hotspot; never laid out, never hit-tested. tex < 0 hides
   *  it; w/h <= 0 draw at the texture's own pixel size. */
  setCursor?(
    tex: number,
    hotX: number,
    hotY: number,
    w: number,
    h: number,
  ): void;
  /** Move the cursor hotspot to a logical point. */
  setCursorPos?(x: number, y: number): void;
  /** web/test hosts only — on PSP the native bin feeds core from the pak. */
  loadStyles?(buf: Uint8Array): void;
  /** web/test hosts only — one call per baked font atlas blob. */
  loadFontAtlas?(buf: Uint8Array): void;
  /** Bounded external glyph cache. These ops perform no filesystem work. */
  fontStreamConfigure?(descriptor: Uint8Array): boolean;
  fontStreamRequests?(): string;
  fontStreamCommit?(glyphs: Uint8Array): number;
  fontStreamStats?(): string;
  /** PFB1 batch lease: 1 ready, 0 pending, -1 missing, -2 budget, -3 stale. */
  fontStreamBatch?(descriptor: Uint8Array): number;
  /** Arm a capture of the text runs painted inside node `root` (0: the
   *  whole surface) on the next draw of `surface` (0 primary, 1 auxiliary).
   *  A system layer reads a screen this way. */
  captureTexts?(surface: number, root: number): boolean;
  /** The last capture: one run per line, "x,y,w,h", a tab, the text. */
  capturedTexts?(surface: number): string;
  /** JS-side convenience; layout measures natively. → width in px. */
  measureText(str: string, fontSlot: number): number;
  /** Soft-wrap break columns for ONE line under maxW px (spec op 43):
   *  ascending UTF-16 code-unit indices, empty = the line fits. The engine
   *  computes greedy word wrap over the same provider that measures and
   *  paints the slot; native-text backends may install the host text
   *  system's wrapper whose positions win. Optional:
   *  hosts that predate it — apps fall back to matching greedy rules over
   *  measureText. */
  wrapText?(str: string, fontSlot: number, maxW: number): number[];

  // -- streamed textures (spec ops 23..25) — deep-zoom tile canvases. Native
  //    hosts (PSP, uihost) implement loadTileTexture so tile bytes never
  //    transit the JS heap; hosts without it fall back to __pak +
  //    uploadTexture in framework/src/tiles.ts. -------------------------------------
  /** Decode tile `index` of a TILESET pak entry (`key`) into a texture.
   *  → generation-tagged handle, or -1 (absent/solid/malformed tile). */
  loadTileTexture?(key: string, index: number): number;
  /** Release a texture slot. The handle is dead afterwards (stale handles
   *  draw nothing — handles are generation-tagged, spec TEX_SLOT_BITS). */
  freeTexture?(handle: number): void;
  /** Upload a self-contained IMG entry blob (framework/compiler/pak.ts layout, incl.
   *  INDEXED8 palette + RLE/filter flags). → handle or -1. */
  uploadImgEntry?(blob: Uint8Array): number;

  // -- host service channel + video plane (spec ops 30..37). Optional: only
  //    native hosts with a tethered companion process (PSPLINK usbhostfs,
  //    PPSSPP memstick dir) implement them. Apps feature-detect: no svcOpen
  //    (or svcOpen -> false) means "not tethered" and the app shows its
  //    connect screen or falls back to a host-appropriate transport. -------
  /** Probe pocket-svc/<app>/ under the tethered share; all later svc/video
   *  paths resolve inside that directory. → whether the mailbox exists. */
  svcOpen?(app: string): boolean;
  /** New COMPLETE JSON lines from the host since the last poll (may batch
   *  several, newline-terminated); undefined when idle. One usbhostfs round
   *  trip — poll once per frame, not per read. */
  svcPoll?(): string | undefined;
  /** Append one JSON line to the app's outbox. */
  svcSend?(line: string): void;
  /** Read a small IMG-entry side file (svc-dir-relative path) into a
   *  texture — host-rendered thumbnails/text strips. → handle or -1. */
  loadImgFile?(path: string): number;
  /** Open a .pkst stream file (svc-dir-relative): validate, allocate the
   *  plane texture, start audio. → success. */
  videoOpen?(path: string): boolean;
  /** Bounded per-frame IO pump — call once per frame while a stream is
   *  open. → source frame index of the presented frame, -1 before any. */
  videoTick?(): number;
  /** The plane texture handle (stable for the session), -1 when closed. */
  videoTexture?(): number;
  /** Stop audio, close the stream, free the plane. */
  videoClose?(): void;

  // -- text sessions. Optional: a host whose keyboard is somewhere else (a
  //    handheld's lower panel, a system keyboard) shows it while a text
  //    field's keyboard session is open and sends input.text events; the
  //    on-screen keyboard's controller calls it (osk-controller.ts). ----
  /** A text field's keyboard session opened (true) or closed (false). */
  textSession?(open: boolean): void;

  // -- DevTools ops (spec ops 18..22, docs/DEVTOOLS.md). Optional: debug-only,
  //    default-off; hosts that predate them (e.g. pocket-mod) simply lack
  //    them and the shim feature-detects. ---------------------------------
  /** Set (0 = clear) the inspected node: the core captures its world AABB
   *  during paint and appends a highlight overlay on top. */
  debugInspect?(id: number): void;
  /** Packed x|y<<16 (i16 halves) of the last captured AABB; -1 if none. */
  debugRectXY?(): number;
  /** Packed w|h<<16 of the same AABB; -1 if none. */
  debugRectWH?(): number;
  /** Freeze the world: tick() no-ops (draw still runs). */
  debugPause?(on: boolean | number): void;
  /** Arm exactly one tick while paused. */
  debugStep?(): void;
  /** Native DevTools transport (PSP mailbox or paired 3DS TCP connection). */
  __dbgActive?(): boolean;
  /** Whether a DevTools client is connected now. Hosts without it keep
   *  sending snapshots whenever the transport exists. */
  __dbgConnected?(): boolean;
  __dbgPoll?(): string | undefined;
  __dbgSend?(line: string): void;
  /** One console line of the guest for the host's own log path, whether a
   *  panel listens or not. */
  __dbgLog?(level: string, text: string): void;
  /** On-demand native screenshot. The host transports bulk pixels outside
   *  the JSON control channel and its bridge converts them to PNG. */
  __dbgShot?(): boolean;
  /** OP.debugStats — one JSON snapshot of device diagnostic counters
   *  (audio/vid/svc) plus build identity (app output name + FNV-1a64 of the
   *  embedded js+pak). Hosts without counters omit the op; the devtools
   *  "stats" message replies with data: null then. */
  debugStats?(): string;

  // -- applications (spec ops 39, 40, 41 and 51). Reserved for a product
  //    host that runs several applications and switches between them; no
  //    host in this repository provides them. pocket-nexus/pocket-shell
  //    implements them and defines their semantics. A guest tests for each
  //    one before it calls it. ---------------------------------------------
  /** OP.appTable — JSON: the host's applications and the running one. */
  appTable?(): string;
  /** OP.appLaunch — request a switch to `output`. → 1 scheduled, 0 not. */
  appLaunch?(output: string): number;
  /** OP.appShot — texture handle of the frame the host captured from the
   *  previous application, -1 when there is none. */
  appShot?(): number;
  /** OP.appClose — request that the host close `output`. → 1 requested, 0 not. */
  appClose?(output: string): number;
  /**
   * Optional host-owned acceptance sink. Applications report a completed,
   * user-visible action; hosts that do not collect hardware receipts omit it.
   * The leading underscores keep this diagnostic outside the portable OP ABI.
   */
  __reportAppAction?(name: string, value: number): void;
  /** Framework target/profile identity (for example "psp" or "vita"). */
  __host?: string;
  /** Generated UI binding generation, independent of the target/profile id. */
  __hostAbi?: number;
  /** Ticks per second of virtual time the host drives this realm at. Absent
   *  means the spec default 60 — hosts that predate per-realm rates only
   *  ever ran 60. Bundles bake their rate (`--hz`) and refuse another. */
  __tickHz?: number;
  /** Host-created auxiliary UI root and target-owned logical viewport. */
  __auxiliarySurface?: { readonly root: number; readonly w: number; readonly h: number };
}

/** Resizable hosts publish their logical UI size as `ui.__viewport` (the core
 *  is resized to it at mount); console hosts omit it — the spec screen is
 *  the viewport. One accessor so every consumer reads the same contract. */
export function hostViewport(ops: HostOps): { w: number; h: number } | null {
  return (
    (ops as HostOps & { __viewport?: { w: number; h: number } }).__viewport ??
    null
  );
}

/** Subscribers to the logical viewport size (`onViewport`). */
const viewportListeners = new Set<(w: number, h: number) => void>();

/**
 * Tell app code that the logical viewport is now `w` × `h`. Each framework
 * entry calls this at the end of its `resizeViewport`, after the root layers
 * and `ui.__viewport` carry the new size, so a listener that lays out from
 * `hostViewport` reads the size it was called with.
 */
export function publishViewport(w: number, h: number): void {
  for (const listener of [...viewportListeners]) listener(w, h);
}

/**
 * Call `listener` with the new logical size on every live-viewport resize.
 * Returns the function that removes it. A host without
 * `display.viewport.live` never calls it: the size an app mounted at is the
 * size it keeps.
 */
export function onViewport(listener: (w: number, h: number) => void): () => void {
  viewportListeners.add(listener);
  return () => {
    viewportListeners.delete(listener);
  };
}

export interface Host {
  ops: HostOps;
  /** Transport/ownership, deliberately independent from the target name. */
  kind: "native" | "injected";
  /** Target/profile reported by the host; "injected" for tests/web adapters. */
  target: string;
  /** Strict hosts throw on unknown class/src; native hosts count silently. */
  strict: boolean;
}

let current: Host | null = null;

export function embeddedBuildHostContract(): BuildHostContract | null {
  const target = typeof __POCKET_TARGET__ === "string" ? __POCKET_TARGET__ : "";
  const hostAbi =
    typeof __POCKET_HOST_ABI__ === "number" ? __POCKET_HOST_ABI__ : POCKET_BINDING_GENERATION;
  if (hostAbi !== POCKET_BINDING_GENERATION) throw new Error(`PocketJS: bundle binding generation ${hostAbi} is unsupported; rebuild for ${POCKET_BINDING_GENERATION}`);
  return target ? { target, hostAbi } : null;
}

/** Fail before mounting when a bundle was packaged for another binding
 *  generation, or baked for a tick rate the host does not drive. The rate
 *  check runs for every native mount — plan-less bundles bake a rate too.
 *  The host's profile id is not compared: device admission decides which
 *  hosts run a package (contracts/spec/admission.ts). */
export function assertNativeHostContract(
  ops: HostOps,
  expected: BuildHostContract | null = embeddedBuildHostContract(),
): void {
  const baked =
    typeof __POCKET_TICK_HZ__ === "number" && __POCKET_TICK_HZ__ > 0
      ? __POCKET_TICK_HZ__
      : 60;
  const declared = ops.__tickHz ?? 60;
  if (declared !== baked) {
    throw new Error(
      ops.__tickHz === undefined
        ? `PocketJS: this bundle bakes ${baked} Hz virtual time but the host declares no ui.__tickHz, ` +
          "which means the 60 Hz default — declare the rate before mount and drive the surface at it " +
          "(pocket_apple set_tick_rate before eval_bundle; PocketSurfaceView.tickRate)"
        : `PocketJS: tick-rate mismatch (bundle baked at ${baked} Hz, host drives ${declared} Hz) — ` +
          "a bundle only runs correctly at the rate it was built with (`--hz`), like glyphs at their density",
    );
  }
  if (expected && expected.hostAbi !== POCKET_BINDING_GENERATION) {
    throw new Error(`PocketJS: native host ABI mismatch (bundle binding generation ${expected.hostAbi} is unsupported; rebuild for ${POCKET_BINDING_GENERATION})`);
  }
  if (ops.__hostAbi !== POCKET_BINDING_GENERATION) {
    throw new Error(`PocketJS: native host ABI mismatch (bundle=${POCKET_BINDING_GENERATION}, host=${ops.__hostAbi ?? "missing"}); rebuild the native host`);
  }
  if (!expected) return;
  if (typeof ops.__host !== "string") {
    throw new Error(
      `PocketJS: this bundle targets "${expected.target}" but the native host predates platform ` +
        "contracts — add __host/__hostAbi to its ui namespace (see framework/src/host.ts HostOps)",
    );
  }
  // The device admitted this package against its profile facts; the host's
  // profile id is provenance and need not equal the compiled one.
}

/**
 * Resolve the host: injected ops win; otherwise `globalThis.ui` (native
 * QuickJS).
 * Throws when neither exists — PocketJS cannot run without a native tree.
 *
 * A namespace is native when it self-identifies with `__host` or carries
 * native resource handles in `__textures`. Both paths require the current
 * binding generation. A low-level injected HostOps object has no native
 * marker and stays strict.
 */
export function detectHost(injected?: HostOps): Host {
  const native = (globalThis as { ui?: HostOps & { __textures?: unknown } }).ui;
  const nativeMarked =
    native !== undefined &&
    (typeof native.__host === "string" || native.__textures !== undefined);
  if (injected) {
    if (native !== undefined && injected === native && nativeMarked) {
      assertNativeHostContract(native);
      return {
        ops: injected,
        kind: "native",
        target: native.__host ?? "unknown",
        strict: false,
      };
    }
    return {
      ops: injected,
      kind: "injected",
      target: injected.__host ?? "injected",
      strict: true,
    };
  }
  if (native !== undefined && nativeMarked) {
    assertNativeHostContract(native);
    return {
      ops: native,
      kind: "native",
      target: native.__host ?? "unknown",
      strict: false,
    };
  }
  if (native) {
    return { ops: native, kind: "injected", target: "injected", strict: true };
  }
  throw new Error(
    "PocketJS: no host — pass HostOps to render() (web/test) or run under a native runtime (globalThis.ui)",
  );
}

/** Install the active host. Called by render(); tests may call it directly. */
export function installHost(host: Host): void {
  current = host;
}

export function getHost(): Host {
  if (!current) {
    throw new Error("PocketJS: host not installed — call render() first");
  }
  return current;
}

export function getOps(): HostOps {
  return getHost().ops;
}

/** The active host's ops, or null before render() installed one: for a
 *  controller that works without a host (the keyboard session in a unit
 *  test) and asks the host for an optional service. */
export function peekOps(): HostOps | null {
  return current?.ops ?? null;
}

const APP_ACTION_NAME = /^[a-z][a-z0-9_.-]{0,62}$/;

/**
 * Report a completed, user-visible application action to an optional native
 * acceptance sink. This is diagnostic evidence, not an input mechanism; on
 * hosts without a sink it is intentionally a no-op.
 */
export function reportAppAction(name: string, value: number): void {
  if (!APP_ACTION_NAME.test(name)) {
    throw new Error(
      "PocketJS: app action names must start with a lowercase letter and contain only a-z, 0-9, _, . or -",
    );
  }
  if (!Number.isInteger(value) || value < -0x80000000 || value > 0x7fffffff) {
    throw new Error(
      "PocketJS: app action values must be signed 32-bit integers",
    );
  }
  getOps().__reportAppAction?.(name, value);
}

// ---------------------------------------------------------------------------
// Frame hookup
// ---------------------------------------------------------------------------
// Every host drives frames the same way: once per vblank/rAF tick it calls
// `globalThis.frame(buttons, analog?, touches?, hits?, touchSurfaces?, rightAnalog?, axisDeltas?, motion?)` with the
// PSP button bitmask (spec BTN)
// and, when the host has an analog stick, the packed nub value
// (x << 8 | y, each axis 0..255, 128 = center — spec ANALOG_CENTER). Hosts
// without a stick pass one argument; the runtime defaults to center, so every
// pre-analog host, tape and golden is unchanged. index.ts composes input
// edge-detection + the renderer's end-of-frame sweep into that entry point
// via installFrameHandler. `motion` is the newest fused estimate the host's
// motion driver published since the previous frame (contracts/spec/motion.ts);
// null or absent means none, and a frame argument replaces a queued estimate.
// The ninth argument carries the frame's text events (text-input.ts) and the
// tenth the frame's pointer with its scroll (pointer.ts), null for none.
// The eleventh holds x then y for each touch word: the exact logical
// position the word clamps to whole pixels in 0..1023 (touch.ts).

export function installFrameHandler(
  fn: (
    buttons: number,
    analog?: number,
    touches?: readonly number[],
    hits?: readonly number[],
    touchSurfaces?: readonly number[],
    rightAnalog?: number,
    axisDeltas?: readonly AxisDelta[],
    motion?: MotionState | null,
    text?: readonly TextEventRecord[],
    pointer?: PointerRecord | null,
    touchPositions?: readonly number[],
  ) => void,
): void {
  (
    globalThis as {
      frame?: (
        buttons: number,
        analog?: number,
        touches?: readonly number[],
        hits?: readonly number[],
        touchSurfaces?: readonly number[],
        rightAnalog?: number,
        axisDeltas?: readonly AxisDelta[],
        motion?: MotionState | null,
        text?: readonly TextEventRecord[],
        pointer?: PointerRecord | null,
        touchPositions?: readonly number[],
      ) => void;
    }
  ).frame = fn;
}

export type ResizeViewportHook = (width: number, height: number) => void;

/**
 * Install the native host's live-viewport callback without coupling the
 * global hook lifecycle to a particular renderer. Restores any previous hook
 * only when the installed callback still owns the slot.
 */
export function installResizeViewportHook(
  resizeViewport: ResizeViewportHook,
): () => void {
  const globals = globalThis as typeof globalThis & {
    __pocketResizeViewport?: ResizeViewportHook;
  };
  const previous = globals.__pocketResizeViewport;
  const hook: ResizeViewportHook = (width, height) =>
    resizeViewport(width, height);
  globals.__pocketResizeViewport = hook;
  return () => {
    if (globals.__pocketResizeViewport !== hook) return;
    if (previous) globals.__pocketResizeViewport = previous;
    else delete globals.__pocketResizeViewport;
  };
}

// ---------------------------------------------------------------------------
// Prop value encoding
// ---------------------------------------------------------------------------

/** Parse '#rgb' | '#rgba' | '#rrggbb' | '#rrggbbaa' into u32 ABGR. */
export function parseHexColor(s: string): number {
  let hex = s.slice(1);
  if (hex.length === 3 || hex.length === 4) {
    hex = [...hex].map(character => character + character).join("");
  }
  if (hex.length !== 6 && hex.length !== 8) {
    throw new Error(
      `PocketJS: bad color '${s}' (expected #rgb/#rgba/#rrggbb/#rrggbbaa)`,
    );
  }
  // Full-string validation: parseInt would silently accept a valid PREFIX
  // ("#ff00zz" -> 0xff00) and paint a wrong color instead of throwing.
  if (!/^[0-9a-fA-F]+$/.test(hex))
    throw new Error(`PocketJS: bad color '${s}'`);
  const n = parseInt(hex, 16);
  if (hex.length === 6) {
    return abgr((n >>> 16) & 255, (n >>> 8) & 255, n & 255, 255);
  }
  return abgr((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
}

/**
 * Encode a JS-side prop value into the single number setProp/animate carries:
 * f32 props pass through, color/int props travel as their u32 bits. Strings
 * are parsed ('#rrggbb' for colors, numeric strings otherwise).
 */
export function encodePropValue(
  prop: PropName,
  value: number | string,
): number {
  const kind = PROP_VALUE_KIND[prop];
  if (typeof value === "string") {
    if (kind === VALUE_KIND.color) return parseHexColor(value);
    const n = Number(value);
    if (Number.isNaN(n)) {
      throw new Error(
        `PocketJS: non-numeric value '${value}' for prop '${prop}'`,
      );
    }
    value = n;
  }
  if (kind === VALUE_KIND.color || kind === VALUE_KIND.int) return value >>> 0;
  return value;
}
