// Native tree mirror + HostOps mutation helpers shared by the Solid and Vue
// Vapor renderers.

import { ENUMS, NODE_TYPE, PROP, ROOT_ID, STYLE_ID_NONE, type PropName } from "../../contracts/spec/spec.ts";
import { encodePropValue, getHost, getOps } from "./host.ts";
import { __notifyTreeMutation, notifyDetached, registerFocusable, registerPress, setDisplayNone } from "./input.ts";
import { clearNodeReferences } from "./model-node-ref.ts";
import { isNativeNode, markNativeNode, nativeRoots } from "./native-roots.ts";
export { isConnected, isNativeNode } from "./native-roots.ts";

export interface NodeMirror {
  /** Native generation-tagged node id. */
  id: number;
  /** spec NODE_TYPE ordinal. */
  type: number;
  parent: NodeMirror | null;
  children: NodeMirror[];
  /** Current text (text nodes only). */
  text?: string;
  /** The `class` prop, for the DevTools tree. */
  class?: string;
  /** Base display for focus traversal. An inline value takes precedence. */
  displayNone?: boolean;
  inlineDisplay?: number | null;
  /** An empty text node that marks a position. */
  anchor?: boolean;
  /** The `sprite` and `frameStep` props of an animated image. */
  sprite?: unknown;
  frameStep?: unknown;
  /** DOM nodeType, tag, attributes and comment text: set when native-dom.ts is installed. */
  domNodeType?: number;
  domTag?: string;
  domAttrs?: Record<string, unknown>;
  domData?: string;
  /** Focus traversal membership (input.ts). */
  focusable?: boolean;
  /** CIRCLE handler while focused (input.ts). */
  onPress?: (() => void) | undefined;
  /** DevTools semantic name (`debugName` prop / <Named> wrapper). */
  debugName?: string;
}

// DevTools (docs/DEVTOOLS.md): one nullable hook, pinged on any structural or
// content mutation of the mirror tree so the shim can re-snapshot lazily.
// A single branch per mutation when devtools is off.
let treeMutationHook: (() => void) | null = null;

export function setTreeMutationHook(fn: (() => void) | null): void {
  treeMutationHook = fn;
}

function treeMutated(): void {
  // Cheap change signal for per-frame consumers (the cursor's hover cache
  // in input.ts) — always counted, hook or no hook.
  __notifyTreeMutation();
  if (treeMutationHook) treeMutationHook();
}

/** Set a node's DevTools semantic name (the `debugName` prop and the
 *  <Named> wrapper both land here). */
export function setDebugName(node: NodeMirror, name: string | undefined): void {
  node.debugName = name || undefined;
  treeMutated();
}

/** The mirror of a native node owns its data and nothing else: a guest keeps
 *  one per node. */
interface NativeNode extends NodeMirror {}
class NativeNode {
  constructor(id: number, type: number, text?: string) {
    this.id = id;
    this.type = type;
    this.parent = null;
    this.children = [];
    if (text !== undefined) this.text = text;
  }
}
markNativeNode(NativeNode.prototype);

/** What a framework written for the DOM adds to the nodes (native-dom.ts). */
export interface NodeExtension {
  created(node: NodeMirror, tag: string, data?: string): void;
  prop(node: NodeMirror, name: string, value: unknown): void;
}
let extension: NodeExtension | undefined;

export function extendNodes(value: NodeExtension, members: object): void {
  extension = value;
  const { constructor: _, ...descriptors } = Object.getOwnPropertyDescriptors(members) as PropertyDescriptorMap;
  Object.defineProperties(NativeNode.prototype, descriptors);
  for (const root of nativeRoots) value.created(root, "root");
}

/** Mirror of the pre-created native root (full-screen flex column, id 1). */
export const rootMirror: NodeMirror = new NativeNode(ROOT_ID, NODE_TYPE.view);

// Roots are never swept as detached nodes.
nativeRoots.add(rootMirror);

/** Makes a mirror built as a plain object a native node. */
export function decorateNativeNode(node: NodeMirror): NodeMirror {
  return isNativeNode(node) ? node : Object.setPrototypeOf(node, NativeNode.prototype);
}

let styleResolver: ((cls: string) => number | undefined) | null = null;

/** Wire the class->styleId lookup (index.ts injects styles.ts's resolveStyle). */
export function setStyleResolver(fn: (cls: string) => number | undefined): void {
  styleResolver = fn;
}

/** Non-strict-host miss counters (PSP: don't crash, count). */
export const missCounters = { unknownClass: 0, unknownTexture: 0 };

const textures = new Map<string, number>();

/** Bind an image key (the `src` string) to an uploadTexture handle. */
export function registerTexture(key: string, handle: number): void {
  textures.set(key, handle);
}

export function resetTextures(): void {
  textures.clear();
}

/**
 * The texture handle registered for an image key. An unknown key throws on
 * strict hosts and counts a miss on native ones (undefined).
 */
export function resolveTexture(key: string): number | undefined {
  const handle = textures.get(key);
  if (handle === undefined) {
    if (getHost().strict) {
      throw new Error(`PocketJS: unknown image src "${key}" - no texture registered under that key`);
    }
    missCounters.unknownTexture++;
  }
  return handle;
}

/** A `sprite` key → its atlas texture handle + animation metadata. */
export interface SpriteMeta {
  /** uploadTexture handle of the atlas. */
  handle: number;
  frames: number;
  cols: number;
  /** vblanks per frame. */
  step: number;
}

const sprites = new Map<string, SpriteMeta>();

/** Bind a sprite key (the `sprite` string) to its atlas handle + meta. */
export function registerSprite(key: string, meta: SpriteMeta): void {
  sprites.set(key, meta);
}

export function resetSprites(): void {
  sprites.clear();
}

const sweepSet = new Set<NodeMirror>();
const retained = new Set<NodeMirror>();

/** Keep a detached subtree alive across frames (skip the sweep). */
export function retain(node: NodeMirror): void {
  retained.add(node);
  sweepSet.delete(node);
}

/** Undo retain(); a still-detached node re-enters the next sweep. */
export function release(node: NodeMirror): void {
  retained.delete(node);
  if (node.parent === null && !nativeRoots.has(node)) sweepSet.add(node);
}

function subtreeHasRetained(node: NodeMirror): boolean {
  if (!node) return false;
  if (retained.has(node)) return true;
  if (node.children) {
    for (let i = 0; i < node.children.length; i++) {
      if (subtreeHasRetained(node.children[i])) return true;
    }
  }
  return false;
}

/** Empties the child lists of a destroyed subtree. A node and its children
 *  refer to each other, which keeps the mirror until the engine's cycle
 *  collector runs; without the lists the last reference to a node frees it.
 *  Parent pointers stay, so a renderer that still holds one of these nodes
 *  finds the parent it expects: insertNode, replaceText and getNextSibling
 *  accept what such a renderer then passes. */
function severSubtree(node: NodeMirror): void {
  const children = node.children;
  for (let i = 0; i < children.length; i++) severSubtree(children[i]!);
  children.length = 0;
}

/**
 * Destroy every subtree removed during the frame and still detached. Called
 * once per frame by globalThis.frame after app code and input handlers ran.
 */
export function runSweep(): void {
  if (sweepSet.size === 0) return;
  const ops = getOps();
  let keep: NodeMirror[] | undefined;
  for (const node of sweepSet) {
    if (!node) continue;
    if (node.parent !== null) continue;
    if (nativeRoots.has(node)) continue;
    if (subtreeHasRetained(node)) {
      (keep ??= []).push(node);
      continue;
    }
    clearNodeReferences(node);
    ops.destroyNode(node.id);
    severSubtree(node);
  }
  sweepSet.clear();
  if (keep) for (let i = 0; i < keep.length; i++) sweepSet.add(keep[i]!);
}

/** Tests: drop sweep/retain state without touching the native tree. */
export function resetRendererState(): void {
  sweepSet.clear();
  retained.clear();
  rootMirror.children.length = 0;
  nativeRoots.clear();
  nativeRoots.add(rootMirror);
}

/** Mirror a root allocated by the native host before the guest mounts. */
export function adoptNativeRoot(id: number, tag = "native-root"): NodeMirror {
  if (!Number.isInteger(id) || id <= ROOT_ID) {
    throw new Error(`PocketJS: invalid adopted native root id ${id}`);
  }
  const root = new NativeNode(id, NODE_TYPE.view);
  extension?.created(root, tag);
  nativeRoots.add(root);
  return root;
}

/** Forget a native root after its guest-owned children have been destroyed. */
export function releaseNativeRoot(root: NodeMirror): void {
  if (root === rootMirror) return;
  if (root.children.length > 0) {
    throw new Error("PocketJS: cannot release a native root with mounted children");
  }
  nativeRoots.delete(root);
  sweepSet.delete(root);
  retained.delete(root);
}

export function createElement(tag: string): NodeMirror {
  const type = (NODE_TYPE as Record<string, number>)[tag];
  if (type === undefined) {
    throw new Error(
      `PocketJS: unknown element <${tag}> - only view/text/image exist`,
    );
  }
  const node = new NativeNode(getOps().createNode(type), type);
  extension?.created(node, tag);
  return node;
}

export function createTextNode(value: string): NodeMirror {
  // Solid universal also passes primitive numbers to the host text boundary.
  value = String(value);
  const ops = getOps();
  const id = ops.createNode(NODE_TYPE.text);
  ops.setText(id, value);
  const node = new NativeNode(id, NODE_TYPE.text, value);
  extension?.created(node, "#text");
  return node;
}

export function createCommentNode(data = ""): NodeMirror {
  const node = createTextNode("");
  node.anchor = true;
  extension?.created(node, "#comment", data);
  return node;
}

export function replaceText(node: NodeMirror | undefined, value: string): void {
  // Solid names a lone text child as its parent's first child, and a destroyed parent has none.
  if (!node) return;
  value = String(value);
  getOps().replaceText(node.id, value);
  node.text = value;
  treeMutated();
}

export function isTextNode(node: NodeMirror): boolean {
  return node.type === NODE_TYPE.text;
}

/** Imperatively replace a text element's content — the text-shaped sibling of
 *  `animate()`/`jump()`: per-frame text (count-ups, tickers, percentages)
 *  drives the native tree through a `nodeRef` instead of re-rendering. On
 *  replay-rendering frameworks a state commit re-prepares the whole root, so
 *  this is the difference between one host op and a full-tree walk per tick.
 *  Accepts the `<Text>` element mirror (updates its text child) or a raw text
 *  mirror. */
export function setTextContent(node: NodeMirror, value: string): void {
  // A <Text> ELEMENT is itself text-typed, but its rendered content lives in
  // #text child mirrors (static plan text included) — prefer the child, and
  // only write the node itself when it is a childless text mirror. Writing
  // the element while a text child exists renders both runs side by side.
  const target = node.children.find(isTextNode) ?? (isTextNode(node) ? node : undefined);
  if (target === undefined) {
    if (getHost().strict) {
      throw new Error("PocketJS: setTextContent() target has no text child");
    }
    return;
  }
  replaceText(target, value);
}

/** Unlink from the current mirror parent (native insertBefore self-unlinks). */
function unlink(node: NodeMirror): void {
  const p = node.parent;
  if (!p) return;
  const i = p.children.indexOf(node);
  if (i >= 0) p.children.splice(i, 1);
  node.parent = null;
}

export function insertNode(parent: NodeMirror, node: NodeMirror, anchor?: NodeMirror | null): void {
  const ops = getOps();
  if (anchor) {
    if (anchor.parent !== parent) throw new Error("PocketJS: insert anchor is not a child of parent");
    // A destroyed parent has an empty child list: its anchors name no position.
    if (!parent.children.includes(anchor)) anchor = null;
  }
  if (anchor === node) {
    // DOM pre-insertion re-anchors on the node's next sibling, so inserting a
    // child before itself is a positional no-op. Solid's keyed reconciler can
    // emit this during an adjacent swap; neither the mirror nor the native
    // host should see a detach followed by a now-invalid anchor.
    sweepSet.delete(node);
    return;
  }
  unlink(node);
  sweepSet.delete(node);
  ops.insertBefore(parent.id, node.id, anchor ? anchor.id : 0);
  if (anchor) {
    const i = parent.children.indexOf(anchor);
    parent.children.splice(i, 0, node);
  } else {
    parent.children.push(node);
  }
  node.parent = parent;
  treeMutated();
}

export function removeNode(parent: NodeMirror, node: NodeMirror): void {
  if (!node) return;
  notifyDetached(node);
  getOps().removeChild(parent.id, node.id);
  unlink(node);
  sweepSet.add(node);
  treeMutated();
}

export function detachNode(parent: NodeMirror, node: NodeMirror): void {
  removeNode(parent, node);
}

export function getParentNode(node: NodeMirror): NodeMirror | undefined {
  return node.parent ?? undefined;
}

export function getFirstChild(node: NodeMirror): NodeMirror | undefined {
  return node.children[0];
}

export function getNextSibling(node: NodeMirror | undefined): NodeMirror | undefined {
  // Solid reconciles against the first child of a parent, which a destroyed parent lacks.
  const p = node?.parent;
  if (!p) return undefined;
  const i = p.children.indexOf(node!);
  return i >= 0 ? p.children[i + 1] : undefined;
}

/** False when no `hidden` in `cls` can be a whole token: each occurrence
 *  touches a character in 33..126, and none of those is whitespace. This
 *  spares `overflow-hidden` and its like the token split below. */
function mayHoldHiddenToken(cls: string): boolean {
  for (let at = cls.indexOf("hidden"); at >= 0; at = cls.indexOf("hidden", at + 1)) {
    const before = at === 0 ? 32 : cls.charCodeAt(at - 1);
    const after = at + 6 === cls.length ? 32 : cls.charCodeAt(at + 6);
    if ((before < 33 || before > 126) && (after < 33 || after > 126)) return true;
  }
  return false;
}

/** The compiler's two base display utilities, in declaration order. */
function syncClassDisplay(node: NodeMirror): void {
  if (node.inlineDisplay != null) return;
  const cls = node.class;
  let hidden = false;
  if (cls && mayHoldHiddenToken(cls)) {
    const tokens = cls.split(/\s+/);
    hidden = tokens.lastIndexOf("hidden") > tokens.lastIndexOf("flex");
  }
  // The host has no clear-override op. Once a display override was removed,
  // keep its slot (null) in sync with subsequent class changes.
  if (node.inlineDisplay === null) {
    getOps().setProp(node.id, PROP.display, hidden ? ENUMS.Display.None : ENUMS.Display.Flex);
  }
  setDisplayNone(node, hidden);
}

function setClass(node: NodeMirror, value: unknown): void {
  const ops = getOps();
  treeMutated();
  if (value == null || value === "") {
    ops.setStyle(node.id, STYLE_ID_NONE);
    syncClassDisplay(node);
    return;
  }
  if (typeof value !== "string") {
    throw new Error("PocketJS: class must be a string literal of utilities");
  }
  const styleId = styleResolver ? styleResolver(value) : undefined;
  if (styleId === undefined) {
    if (getHost().strict) {
      throw new Error(
        `PocketJS: unknown class "${value}" - not in the compiled style table ` +
          "(dynamic classes must be ternaries of full literals)",
      );
    }
    missCounters.unknownClass++;
    return;
  }
  ops.setStyle(node.id, styleId);
  syncClassDisplay(node);
}

function setSrc(node: NodeMirror, value: unknown): void {
  const ops = getOps();
  if (value == null || value === "") {
    ops.setImage(node.id, -1);
    return;
  }
  if (typeof value !== "string") {
    throw new Error("PocketJS: src must be a string key");
  }
  const handle = resolveTexture(value);
  if (handle !== undefined) ops.setImage(node.id, handle);
}

/** `sprite` prop → bind an animated sprite atlas. Auto-play is native; JS never
 *  touches it per frame. Clearing reverts the node to a plain (empty) image. */
function spriteStep(node: NodeMirror, fallback: number, value: unknown = node.frameStep): number {
  if (value == null) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error("PocketJS: frameStep must be a finite number");
  }
  return Math.min(0xffff, Math.max(1, Math.floor(value)));
}

function setSpriteSrc(node: NodeMirror, value: unknown): void {
  const ops = getOps();
  if (value == null || value === "") {
    ops.setSprite(node.id, -1, 0, 0, 0);
    return;
  }
  if (typeof value !== "string") {
    throw new Error("PocketJS: sprite must be a string key");
  }
  const meta = sprites.get(value);
  if (meta === undefined) {
    if (getHost().strict) {
      throw new Error(
        `PocketJS: unknown sprite "${value}" - no sprite atlas registered under that key`,
      );
    }
    missCounters.unknownTexture++;
    return;
  }
  ops.setSprite(node.id, meta.handle, meta.frames, meta.cols, spriteStep(node, meta.step));
}

type StyleObject = Record<string, number | string>;

function setStyleObject(node: NodeMirror, value: unknown, prev: unknown): void {
  const ops = getOps();
  const next = (value ?? {}) as StyleObject;
  const before = (prev ?? {}) as StyleObject;
  let changed = false;
  // Only a replacement style has a previous object. Imperative patches
  // (e.g. changing opacity) must leave unrelated input properties intact.
  if (before.hitPass !== undefined && next.hitPass === undefined) {
    ops.setProp(node.id, PROP.hitPass, 0);
    changed = true;
  }
  if (before.display !== undefined && next.display === undefined) {
    node.inlineDisplay = null;
    syncClassDisplay(node);
    changed = true;
  }
  for (const key in next) {
    const v = next[key];
    if (before[key] === v || v === undefined) continue;
    const propId = (PROP as Record<string, number>)[key];
    if (propId === undefined) {
      throw new Error(`PocketJS: unknown style prop '${key}' (see spec PROP)`);
    }
    const encoded = encodePropValue(key as PropName, v);
    ops.setProp(node.id, propId, encoded);
    if (propId === PROP.display) {
      node.inlineDisplay = encoded;
      setDisplayNone(node, encoded === ENUMS.Display.None);
    }
    changed = true;
  }
  // Inline style props move geometry — signal per-frame consumers (cursor
  // hover cache) exactly like class/tree mutations do.
  if (changed) treeMutated();
}

export function setProp<T>(node: NodeMirror, name: string, value: T, prev?: T): T {
  if (value === prev && name !== "style") return value;
  if (name === "className") name = "class";
  extension?.prop(node, name, value);
  switch (name) {
    case "class":
      node.class = typeof value === "string" ? value : undefined;
      setClass(node, value);
      return value;
    case "onPress":
    case "on:press":
      registerPress(node, value as (() => void) | undefined);
      return value;
    case "src":
      setSrc(node, value);
      return value;
    case "sprite":
      node.sprite = value;
      setSpriteSrc(node, value);
      return value;
    case "frameStep":
      if (value != null) spriteStep(node, 1, value);
      node.frameStep = value;
      if (node.sprite != null) {
        const key = node.sprite;
        const meta = sprites.get(String(key));
        if (meta !== undefined) {
          getOps().setSprite(
            node.id,
            meta.handle,
            meta.frames,
            meta.cols,
            spriteStep(node, meta.step, value),
          );
        } else {
          setSpriteSrc(node, key);
        }
      }
      return value;
    case "style":
      setStyleObject(node, value, prev);
      return value;
    case "focusable":
      registerFocusable(node, !!value);
      return value;
    case "debugName":
      setDebugName(node, value == null ? undefined : String(value));
      return value;
    case "ref":
    case "nodeRef":
    case "key":
    case "children":
      return value;
    default:
      break;
  }
  if (name === "classList") {
    throw new Error(
      "PocketJS: classList is not supported - use ternaries of full class literals",
    );
  }
  if (name.startsWith("on:") || name.startsWith("bool:") || name.startsWith("prop:")) {
    throw new Error(`PocketJS: unsupported namespaced attribute '${name}'`);
  }
  throw new Error(`PocketJS: unknown property '${name}' on <${tagName(node)}>`);
}

export type HostProps = Record<string, unknown>;

export function applyProps(node: NodeMirror, next: HostProps, prev: HostProps = {}): void {
  const seen = new Set<string>();
  for (const key of Object.keys(next)) {
    seen.add(key);
    setProp(node, key, next[key], prev[key]);
  }
  for (const key of Object.keys(prev)) {
    if (seen.has(key)) continue;
    if (key === "children" || key === "key" || key === "ref" || key === "nodeRef") continue;
    setProp(node, key, undefined, prev[key]);
  }
}

export function clearContainer(container: NodeMirror): void {
  for (const child of [...container.children]) removeNode(container, child);
}

/** The element name of a node: view, text or image. */
export function tagName(node: NodeMirror): string {
  for (const key of Object.keys(NODE_TYPE)) {
    if ((NODE_TYPE as Record<string, number>)[key] === node.type) return key;
  }
  return String(node.type);
}
