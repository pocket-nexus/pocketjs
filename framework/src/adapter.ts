// Public adapter SDK for mounting external UI frameworks onto PocketJS's
// native tree and deterministic frame runtime.
//
// Third-party frameworks (Svelte, Effect UI, React, Preact, custom compilers)
// import `@pocketjs/framework/adapter` (and `@pocketjs/framework/native-tree`
// when they drive NodeMirror directly) so they share the exact same HostOps,
// style table, font atlases, gesture pump, virtual clock, DevTools snapshot,
// and deterministic simulator (`programs/sim/sim.ts`) as built-in frameworks.

if (typeof (globalThis as { queueMicrotask?: unknown }).queueMicrotask !== "function") {
  (globalThis as { queueMicrotask?: (fn: () => void) => void }).queueMicrotask = (
    fn: () => void,
  ) => {
    Promise.resolve().then(fn);
  };
}

import {
  detectHost,
  getOps,
  hostViewport,
  installFrameHandler,
  installHost,
  installResizeViewportHook,
  publishViewport,
  type HostOps,
} from "./host.ts";
import { initDevtools, wrapFrameHandler } from "./devtools.ts";
import {
  applyProps,
  clearContainer,
  createCommentNode,
  createElement,
  createTextNode,
  decorateNativeNode,
  detachNode,
  getFirstChild,
  getNextSibling,
  getParentNode,
  insertNode,
  isNativeNode,
  isTextNode,
  missCounters,
  registerSprite as rendererRegisterSprite,
  registerTexture as rendererRegisterTexture,
  release,
  removeNode,
  replaceText,
  resetRendererState,
  retain,
  rootMirror,
  runSweep,
  setProp,
  setStyleResolver,
  setTextContent,
  type HostProps,
  type NodeMirror,
} from "./native-tree.ts";
import { installNativeDom } from "./native-dom.ts";
import { getOverlayRoot, setOverlayRoot } from "./overlay.ts";
import { mountAuxiliarySurface, unmountAuxiliarySurface } from "./display.ts";
import { registerStyles, resolveStyle } from "./styles.ts";
import {
  handleFrame,
  pressNode,
  registerFocusable,
  registerPress,
  setActiveNode,
  setAuxiliaryHitRoot,
  setHitRoot,
  setInputRoot,
  withDeferredPress,
  type DeferredPress,
} from "./input.ts";
import { __resetAnalog, __setAnalog } from "./analog.ts";
import { __runGestures, attachGesture, pushTouchBlock, resetGestures } from "./gesture-core.ts";
import { installTouchActivation } from "./touch-activation.ts";
import { __resetTouches, __setTouches } from "./touch.ts";
import { __dispatchScroll, __resetPointer, __setPointer, type PointerRecord } from "./pointer.ts";
import { __advanceClock, after, resetClock, simulationHz, ticksPerFrame, virtualFrame, virtualNow } from "./clock.ts";
import { __drainEffects, resetEffects } from "./effects.ts";
import { runServicePumps } from "./services.ts";
import { entries as pakEntries, get as pakGet, hasPack, loadPack } from "./pak.ts";
import { STYLE_IDS as DEFAULT_STYLE_IDS } from "./styles.generated.ts";
import { BTN, ENUMS, PROP, SCREEN_H, SCREEN_W } from "../../contracts/spec/spec.ts";

export interface AdapterMountOptions {
  /** web/wasm/test hosts inject their ops here; omit when globalThis.ui is set. */
  ops?: HostOps;
  /** STYLE_IDS table (class literal -> styleId). Defaults to the build's styles.generated.ts. */
  styles?: Record<string, number>;
  /** App pack; defaults to globalThis.__pak when present. */
  pak?: ArrayBuffer;
  /** Optional synchronous flush wrapper around each frame's gestures + frame hooks + input. */
  flush?: (run: () => void) => void;
  /** Optional framework name reported in diagnostics. */
  framework?: string;
}

type AdapterFrameCallback = (buttons: number) => void;

const frameCallbacks = new Set<AdapterFrameCallback>();

/** Register a per-frame callback outside any specific UI framework's lifecycle. */
export function onAdapterFrame(cb: AdapterFrameCallback): () => void {
  frameCallbacks.add(cb);
  return () => {
    frameCallbacks.delete(cb);
  };
}

function resetAdapterFrameHooks(): void {
  frameCallbacks.clear();
  __resetAnalog();
}

function runAdapterFrameHooks(buttons: number): void {
  for (const cb of [...frameCallbacks]) cb(buttons);
}

const STYLES_KEY = "ui:styles";
const FONT_PREFIX = "ui:font.";
const IMG_PREFIX = "ui:img.";
const SPRITE_PREFIX = "ui:sprite.";

function globalOps(): HostOps | undefined {
  return (globalThis as { ui?: HostOps }).ui;
}

function uploadPakImages(ops: HostOps): void {
  if ((ops as HostOps & { __textures?: unknown }).__textures) return;
  for (const key of pakEntries(IMG_PREFIX)) {
    const blob = pakGet(key);
    let handle: number;
    if (ops.uploadImgEntry) {
      handle = ops.uploadImgEntry(blob);
    } else {
      const dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
      handle = ops.uploadTexture(
        blob.subarray(8),
        dv.getUint16(0, true),
        dv.getUint16(2, true),
        blob[4],
      );
    }
    if (handle >= 0) rendererRegisterTexture(key.slice(IMG_PREFIX.length), handle);
  }
}

function uploadPakSprites(ops: HostOps): void {
  if ((ops as HostOps & { __sprites?: unknown }).__sprites) return;
  for (const key of pakEntries(SPRITE_PREFIX)) {
    const blob = pakGet(key);
    const dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
    const w = dv.getUint16(0, true);
    const h = dv.getUint16(2, true);
    const format = blob[4];
    const frames = dv.getUint16(6, true);
    const cols = dv.getUint16(8, true);
    const step = dv.getUint16(10, true);
    const handle = ops.uploadTexture(blob.subarray(16), w, h, format);
    if (handle >= 0) {
      rendererRegisterSprite(key.slice(SPRITE_PREFIX.length), { handle, frames, cols, step });
    }
  }
}

function createLayer(style: Record<string, number>): NodeMirror {
  const layer = createElement("view");
  setProp(layer, "style", style, undefined);
  return layer;
}

let appLayer: NodeMirror | null = null;
let overlayLayer: NodeMirror | null = null;

export function resizeAdapterViewport(w: number, h: number): void {
  if (!appLayer || !overlayLayer) return;
  setProp(appLayer, "style", { width: w, height: h, overflow: ENUMS.Overflow.Hidden }, undefined);
  setProp(
    overlayLayer,
    "style",
    {
      width: w,
      height: h,
      posType: ENUMS.PosType.Absolute,
      insetT: 0,
      insetR: 0,
      insetB: 0,
      insetL: 0,
      zIndex: 1000,
      hitPass: 1,
    },
    undefined,
  );
  const ops = getOps() as HostOps & { __viewport?: { w: number; h: number } };
  ops.__viewport = { w, h };
  publishViewport(w, h);
}

const runDeferredGestures = (defer: DeferredPress): void => withDeferredPress(defer, __runGestures);

/**
 * Mount any external UI framework onto PocketJS's native tree and deterministic
 * frame runtime.
 *
 * `mountTree` receives the sized `appRoot` NodeMirror and returns a cleanup
 * function invoked when the app unmounts.
 */
export function mountAdapter(
  mountTree: (appRoot: NodeMirror) => (() => void) | void,
  opts: AdapterMountOptions = {},
): () => void {
  const ops = opts.ops ?? globalOps();
  if (!ops) {
    throw new Error("PocketJS adapter: mountAdapter() requires globalThis.ui or opts.ops");
  }
  const pak = opts.pak ?? (globalThis as { __pak?: ArrayBuffer }).__pak;
  if (pak) loadPack(pak);
  uploadPakImages(ops);
  uploadPakSprites(ops);

  const host = detectHost(ops);
  installHost(host);

  setStyleResolver(resolveStyle);
  registerStyles(opts.styles ?? DEFAULT_STYLE_IDS);

  const nativeTextureTable = host.kind === "native"
    ? (host.ops as HostOps & { __textures?: Record<string, number> }).__textures
    : undefined;
  if (host.kind === "native") {
    if (nativeTextureTable) {
      for (const key in nativeTextureTable) {
        rendererRegisterTexture(key, nativeTextureTable[key]);
      }
    }
    const spr = (
      host.ops as HostOps & {
        __sprites?: Record<string, { handle: number; frames: number; cols: number; step: number }>;
      }
    ).__sprites;
    if (spr) {
      for (const key in spr) rendererRegisterSprite(key, spr[key]);
    }
  }

  if (host.kind === "injected" || nativeTextureTable === undefined) {
    if (hasPack()) {
      for (const key of pakEntries()) {
        if (key === STYLES_KEY) {
          host.ops.loadStyles?.(pakGet(key));
        } else if (key.startsWith(FONT_PREFIX)) {
          host.ops.loadFontAtlas?.(pakGet(key));
        }
      }
    }
  }

  const auxiliary = mountAuxiliarySurface(host.ops);
  const viewport = hostViewport(host.ops);
  const layerW = viewport?.w ?? SCREEN_W;
  const layerH = viewport?.h ?? SCREEN_H;
  const appRoot = createLayer({
    width: layerW,
    height: layerH,
    overflow: ENUMS.Overflow.Hidden,
  });
  const overlayRoot = createLayer({
    width: layerW,
    height: layerH,
    posType: ENUMS.PosType.Absolute,
    insetT: 0,
    insetR: 0,
    insetB: 0,
    insetL: 0,
    zIndex: 1000,
    hitPass: 1,
  });
  insertNode(rootMirror, appRoot);
  insertNode(rootMirror, overlayRoot);
  setOverlayRoot(overlayRoot);
  appLayer = appRoot;
  overlayLayer = overlayRoot;

  setInputRoot(appRoot);
  setHitRoot(rootMirror);
  setAuxiliaryHitRoot(auxiliary?.native ?? null);
  resetAdapterFrameHooks();
  resetGestures();
  installTouchActivation();
  resetClock();
  resetEffects();
  initDevtools(host.ops);

  const flush = opts.flush ?? ((run: () => void) => run());
  installFrameHandler(
    wrapFrameHandler((
      buttons: number,
      analog: number,
      touches?: readonly number[],
      hits?: readonly number[],
      touchSurfaces?: readonly number[],
      rightAnalog?: number,
      _axisDeltas?: unknown,
      _motion?: unknown,
      _text?: unknown,
      pointer?: PointerRecord | null,
      touchPositions?: readonly number[],
    ) => {
      __setAnalog(analog, rightAnalog);
      __setTouches(touches, hits, touchSurfaces, touchPositions);
      __setPointer(pointer);
      runServicePumps();
      __drainEffects();
      __dispatchScroll();
      const deferredPresses: Array<() => void> = [];
      const defer: DeferredPress = (_node, invoke) => deferredPresses.push(invoke);
      flush(() => {
        __advanceClock();
        runDeferredGestures(defer);
        runAdapterFrameHooks(buttons);
        handleFrame(buttons, defer);
        for (const fn of deferredPresses) fn();
      });
      runSweep();
    }),
  );

  const dispose = mountTree(appRoot);
  const removeResizeViewportHook = installResizeViewportHook(resizeAdapterViewport);
  return () => {
    removeResizeViewportHook();
    __resetTouches();
    __resetPointer();
    resetGestures();
    resetAdapterFrameHooks();
    dispose?.();
    setInputRoot(null);
    setHitRoot(null);
    setAuxiliaryHitRoot(null);
    setOverlayRoot(null);
    appLayer = null;
    overlayLayer = null;
    for (const child of rootMirror.children.splice(0)) {
      child.parent = null;
      host.ops.destroyNode(child.id);
    }
    unmountAuxiliarySurface(host.ops);
    runSweep();
  };
}

// An adapter's framework may treat nodes as DOM nodes.
installNativeDom();

// Re-export the framework-neutral native tree, gestures, kinetics, animation,
// clock, and host primitives so external adapters have one stable import root.
export {
  applyProps,
  clearContainer,
  createCommentNode,
  createElement,
  createTextNode,
  decorateNativeNode,
  detachNode,
  getFirstChild,
  getNextSibling,
  getParentNode,
  insertNode,
  isNativeNode,
  isTextNode,
  missCounters,
  release,
  removeNode,
  replaceText,
  resetRendererState,
  retain,
  rootMirror,
  runSweep,
  setProp,
  setStyleResolver,
  setTextContent,
  type HostProps,
  type NodeMirror,
};
export { getOverlayRoot, setOverlayRoot };
export { attachGesture, pushTouchBlock, type GestureContact, type GestureHandle, type GestureOptions, type GesturePhase, type GesturePinch, type GestureRegion } from "./gesture-core.ts";
export { createScrollerWith, type DpadScrollOptions, type Scroller, type ScrollerCell, type ScrollerOptions, type ScrollerState } from "./kinetics-core.ts";
export { animate, cancelAnim, createJumpBatch, jump, spring, type AnimateOptions, type EasingName, type JumpBatch } from "./anim.ts";
export { after, simulationHz, ticksPerFrame, virtualFrame, virtualNow };
export { detectHost, getOps, hostViewport, onViewport, reportAppAction, type Host, type HostOps } from "./host.ts";
export { pressNode, registerFocusable, registerPress, setActiveNode };
export { registerStyles, resolveStyle };
export { BTN, ENUMS, PROP, SCREEN_H, SCREEN_W };
