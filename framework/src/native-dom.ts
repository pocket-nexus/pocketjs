// The DOM-shaped side of a native node: the members and the attribute cache
// that runtimes written for the DOM use. Vue Vapor's renderer and the adapter
// SDK install it. Solid's renderer drives the native tree itself, so a Solid
// guest has neither this code nor these fields.
import {
  clearContainer,
  createCommentNode,
  createElement,
  createTextNode,
  extendNodes,
  getNextSibling,
  insertNode,
  isConnected,
  isTextNode,
  removeNode,
  replaceText,
  setProp,
  tagName,
  type NodeMirror,
} from "./native-tree.ts";

const DOM_ELEMENT = 1;
const DOM_TEXT = 3;
const DOM_COMMENT = 8;
/** Props `setProp` takes; other attributes stay in the cache. */
const NATIVE_ATTRIBUTE_NAMES = new Set([
  "class",
  "className",
  "style",
  "src",
  "sprite",
  "frameStep",
  "onPress",
  "on:press",
  "focusable",
  "debugName",
  "ref",
  "nodeRef",
  "key",
  "children",
]);
const UNCACHED = new Set(["children", "key", "ref", "nodeRef"]);
const CLASS_LIST = { add() {}, remove() {} };

function cacheAttribute(node: NodeMirror, name: string, value: unknown): void {
  const attributes = (node.domAttrs ??= {});
  if (value == null) delete attributes[name];
  else attributes[name] = value;
}

function setDomAttribute(node: NodeMirror, name: string, value: unknown): void {
  if (NATIVE_ATTRIBUTE_NAMES.has(name)) setProp(node, name, value, node.domAttrs?.[name]);
  else cacheAttribute(node, name, value);
}

function cloneNativeNode(node: NodeMirror, deep: boolean): NodeMirror {
  const nodeType = node.domNodeType ?? (isTextNode(node) ? DOM_TEXT : DOM_ELEMENT);
  const clone =
    nodeType === DOM_TEXT
      ? createTextNode(node.text ?? "")
      : nodeType === DOM_COMMENT
        ? createCommentNode(node.domData ?? "")
        : createElement(node.domTag ?? tagName(node));
  for (const key of Object.keys(node.domAttrs ?? {})) {
    setDomAttribute(clone, key, node.domAttrs![key]);
  }
  if (deep) {
    for (const child of node.children) insertNode(clone, cloneNativeNode(child, true));
  }
  return clone;
}

interface DomMembers extends NodeMirror {}
class DomMembers {
  get nodeType(): number { return this.domNodeType ?? (isTextNode(this) ? DOM_TEXT : DOM_ELEMENT); }
  get nodeValue(): string { return this.domNodeType === DOM_COMMENT ? this.domData ?? "" : this.text ?? ""; }
  set nodeValue(value: unknown) {
    if (this.domNodeType === DOM_COMMENT) this.domData = String(value ?? "");
    else replaceText(this, String(value ?? ""));
  }
  get data(): string { return this.nodeValue; }
  set data(value: unknown) { this.nodeValue = value; }
  get textContent(): string {
    if (this.domNodeType === DOM_COMMENT) return this.domData ?? "";
    if (isTextNode(this)) return this.text ?? "";
    return this.children.map((child) => child.text ?? "").join("");
  }
  set textContent(value: unknown) {
    const text = String(value ?? "");
    if (this.domNodeType === DOM_COMMENT) {
      this.domData = text;
    } else if (isTextNode(this)) {
      replaceText(this, text);
    } else {
      clearContainer(this);
      if (text) insertNode(this, createTextNode(text));
    }
  }
  get parentNode(): NodeMirror | null { return this.parent; }
  get parentElement(): NodeMirror | null { return this.parent; }
  get childNodes(): NodeMirror[] { return this.children; }
  get firstChild(): NodeMirror | null { return this.children[0] ?? null; }
  get lastChild(): NodeMirror | null { return this.children[this.children.length - 1] ?? null; }
  get nextSibling(): NodeMirror | null { return getNextSibling(this) ?? null; }
  get previousSibling(): NodeMirror | null {
    const parent = this.parent;
    if (!parent) return null;
    const index = parent.children.indexOf(this);
    return index > 0 ? parent.children[index - 1] : null;
  }
  get tagName(): string { return (this.domTag ?? tagName(this)).toUpperCase(); }
  get nodeName(): string {
    if (this.domNodeType === DOM_TEXT) return "#text";
    if (this.domNodeType === DOM_COMMENT) return "#comment";
    return this.tagName;
  }
  get className(): string { return String(this.domAttrs?.class ?? ""); }
  set className(value: unknown) { setProp(this, "class", value, this.domAttrs?.class); }
  get isConnected(): boolean { return isConnected(this); }
  /** Vue writes to a node's own style object; it exists once something reads it. */
  get style(): unknown { return (this.style = { length: 0, item: () => "" }); }
  set style(value: unknown) { Object.defineProperty(this, "style", { value, writable: true, configurable: true, enumerable: true }); }
  get classList(): unknown { return CLASS_LIST; }
  appendChild(child: NodeMirror): NodeMirror { insertNode(this, child); return child; }
  insertBefore(child: NodeMirror, anchor?: NodeMirror | null): NodeMirror { insertNode(this, child, anchor ?? null); return child; }
  removeChild(child: NodeMirror): NodeMirror { removeNode(this, child); return child; }
  replaceChild(next: NodeMirror, current: NodeMirror): NodeMirror {
    insertNode(this, next, current);
    removeNode(this, current);
    return current;
  }
  cloneNode(deep = false): NodeMirror { return cloneNativeNode(this, !!deep); }
  remove(): void { if (this.parent) removeNode(this.parent, this); }
  setAttribute(name: string, value: unknown): void { setDomAttribute(this, name, value); }
  removeAttribute(name: string): void { setDomAttribute(this, name, undefined); }
  getAttribute(name: string): string | null {
    const value = this.domAttrs?.[name];
    return value == null ? null : String(value);
  }
  hasAttribute(name: string): boolean { return this.domAttrs?.[name] != null; }
  hasChildNodes(): boolean { return this.children.length > 0; }
  contains(other: NodeMirror | null | undefined): boolean {
    let current = other ?? null;
    while (current) {
      if (current === this) return true;
      current = current.parent;
    }
    return false;
  }
  addEventListener(): void {}
  removeEventListener(): void {}
}

let installed = false;
/** Call before the first node is created. */
export function installNativeDom(): void {
  if (installed) return;
  installed = true;
  extendNodes({
    created(node, tag, data) {
      node.domNodeType = tag === "#text" ? DOM_TEXT : tag === "#comment" ? DOM_COMMENT : DOM_ELEMENT;
      node.domTag = tag;
      if (data !== undefined) node.domData = data;
    },
    prop(node, name, value) { if (!UNCACHED.has(name)) cacheAttribute(node, name, value); },
  }, DomMembers.prototype);
}
