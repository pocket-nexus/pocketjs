// Octane runtime entry: render(App) / mount(App).

import "./scheduler-polyfill.ts";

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
  createElement,
  flushUniversalSync,
  insertNode,
  registerSprite as rendererRegisterSprite,
  registerTexture as rendererRegisterTexture,
  render as rendererRender,
  rootMirror,
  runSweep,
  setProp,
  setStyleResolver,
  type NodeMirror,
  type OctaneRenderRoot,
} from "./renderer-octane.ts";
import { setOverlayRoot } from "./overlay.ts";
import { mountAuxiliarySurface, unmountAuxiliarySurface } from "./display.ts";
import { registerStyles, resolveStyle } from "./styles.ts";
import { handleFrame, setAuxiliaryHitRoot, setHitRoot, setInputRoot, withDeferredPress, type DeferredPress } from "./input.ts";
import { __setAnalog, resetFrameHooks, runFrameHooks } from "./frame-octane.tsx";
import { __runGestures, resetGestures } from "./gesture-core.ts";
import { installTouchActivation } from "./touch-activation.ts";
import { __resetTouches, __setTouches } from "./touch.ts";
import { __dispatchScroll, __resetPointer, __setPointer, type PointerRecord } from "./pointer.ts";
import { __advanceClock, resetClock } from "./clock.ts";
import { __drainEffects, resetEffects } from "./effects.ts";
import { runServicePumps } from "./services.ts";
import { entries as pakEntries, get as pakGet, hasPack, loadPack } from "./pak.ts";
import { STYLE_IDS as DEFAULT_STYLE_IDS } from "./styles.generated.ts";
import { ENUMS, SCREEN_H, SCREEN_W } from "../../contracts/spec/spec.ts";

export interface RenderOptions {
  /** web/wasm/test hosts inject their ops here; omit on PSP (globalThis.ui). */
  ops?: HostOps;
  /** STYLE_IDS table (styles.generated.ts) - class literal -> styleId. */
  styles?: Record<string, number>;
  /** App pack; defaults to globalThis.__pak when present. */
  pak?: ArrayBuffer;
}

export type MountOptions = RenderOptions;

const STYLES_KEY = "ui:styles";
const FONT_PREFIX = "ui:font.";
const IMG_PREFIX = "ui:img.";
const SPRITE_PREFIX = "ui:sprite.";

export function frameworkName(): "Octane" {
  return "Octane";
}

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
    const psm = blob[4];
    const frames = dv.getUint16(6, true);
    const cols = dv.getUint16(8, true);
    const step = dv.getUint16(10, true);
    const handle = ops.uploadTexture(blob.subarray(16), w, h, psm);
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

export function resizeViewport(w: number, h: number): void {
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
    },
    undefined,
  );
  const ops = getOps() as HostOps & { __viewport?: { w: number; h: number } };
  ops.__viewport = { w, h };
  publishViewport(w, h);
}

export function render(code: OctaneRenderRoot, opts: RenderOptions = {}): () => void {
  const host = detectHost(opts.ops);
  installHost(host);

  setStyleResolver(resolveStyle);
  if (opts.styles) registerStyles(opts.styles);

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

  // Transitional native ports can retain strict target/ABI identity while
  // loading resources from globalThis.__pak until they gain a native parser.
  // Established console hosts publish __textures, including an empty table.
  if (host.kind === "injected" || nativeTextureTable === undefined) {
    if (opts.pak) loadPack(opts.pak);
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
  });
  insertNode(rootMirror, appRoot);
  insertNode(rootMirror, overlayRoot);
  setOverlayRoot(overlayRoot);
  appLayer = appRoot;
  overlayLayer = overlayRoot;

  setInputRoot(appRoot);
  setHitRoot(rootMirror);
  setAuxiliaryHitRoot(auxiliary?.native ?? null);
  resetFrameHooks();
  resetGestures();
  installTouchActivation();
  resetClock(); // clock policy + effect shell (docs/DETERMINISM.md), same as Solid
  resetEffects();
  initDevtools(host.ops); // DevTools shim (docs/DEVTOOLS.md), same as the Solid path.
  const runDeferredGestures = (defer: DeferredPress): void => withDeferredPress(defer, __runGestures);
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
      __advanceClock();
      __setAnalog(analog, rightAnalog);
      __setTouches(touches, hits, touchSurfaces, touchPositions);
      __setPointer(pointer);
      runServicePumps();
      __drainEffects();
      __dispatchScroll();
      // Octane schedules re-renders on the microtask queue; the sync boundary
      // drains them before the sweep so a frame's commits land in that frame.
      flushUniversalSync(() => {
        const deferredPresses: Array<() => void> = [];
        const defer: DeferredPress = (_node, invoke) => deferredPresses.push(invoke);
        runDeferredGestures(defer);
        runFrameHooks(buttons);
        handleFrame(buttons, defer);
        for (const fn of deferredPresses) fn();
      });
      runSweep();
    }),
  );

  const dispose = rendererRender(code, appRoot);
  const removeResizeViewportHook = installResizeViewportHook(resizeViewport);
  return () => {
    removeResizeViewportHook();
    __resetTouches();
    __resetPointer();
    resetGestures();
    dispose();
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

export function mount(code: OctaneRenderRoot, opts: MountOptions = {}): () => void {
  const ops = opts.ops ?? globalOps();
  if (!ops) {
    throw new Error("PocketJS: mount() requires globalThis.ui or opts.ops");
  }
  if (opts.pak) loadPack(opts.pak);
  uploadPakImages(ops);
  uploadPakSprites(ops);
  return render(code, {
    ops,
    styles: opts.styles ?? DEFAULT_STYLE_IDS,
    pak: opts.pak,
  });
}

export type { HostOps, Host } from "./host.ts";
export { detectHost, installHost, getOps, onViewport } from "./host.ts";
export type { NodeMirror, OctaneRenderRoot } from "./renderer-octane.ts";
export {
  retain,
  release,
  runSweep,
  registerTexture,
  registerSprite,
  missCounters,
} from "./renderer-octane.ts";
export { setTextContent } from "./native-tree.ts";
export { registerStyles, resolveStyle } from "./styles.ts";
export { entries as pakEntries, get as pakGet, loadPack, resetPack } from "./pak.ts";
