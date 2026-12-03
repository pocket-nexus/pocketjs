// Minimal DOM facade for Vue Vapor over PocketJS's native tree mirror.

import {
  createCommentNode,
  createElement,
  createTextNode,
  insertNode,
  isNativeNode,
  setProp,
  type NodeMirror,
} from "./native-tree.ts";
import { installNativeDom } from "./native-dom.ts";

interface TemplateLike {
  content: {
    childNodes: NodeMirror[];
    firstChild: NodeMirror | null;
  };
  innerHTML: string;
}

interface PocketDocumentLike {
  createElement(tag: string): TemplateLike | NodeMirror;
  createElementNS(namespace: string, tag: string): NodeMirror;
  createTextNode(value?: string): NodeMirror;
  createComment(value?: string): NodeMirror;
  querySelector(): null;
  addEventListener(): void;
  removeEventListener(): void;
}

function parseAttrs(raw: string, node: NodeMirror): void {
  const re = /([A-Za-z_:][-A-Za-z0-9_:]*)(?:=(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw))) {
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    setProp(node, match[1], value, undefined);
  }
}

function parseTemplateHtml(html: string): NodeMirror[] {
  if (!html) return [];
  // "<!-- ... -->" is a Comment node; falling through to text would paint the
  // source. Anything after the comment is parsed on its own, so a run of
  // comments (or a comment ahead of the element) can't fall back to text either.
  if (html.startsWith("<!--")) {
    const end = html.indexOf("-->");
    if (end >= 0) {
      return [createCommentNode(html.slice(4, end)), ...parseTemplateHtml(html.slice(end + 3))];
    }
  }
  if (!html.startsWith("<")) return [createTextNode(html)];
  const match = html.match(/^<([A-Za-z][A-Za-z0-9_-]*)([^>]*)>([\s\S]*)$/);
  if (!match) return [createTextNode(html)];
  const [, tag, attrs, rest] = match;
  const node = createElement(tag.toLowerCase());
  parseAttrs(attrs, node);
  const text = rest.replace(new RegExp(`</${tag}>$`, "i"), "");
  if (text) insertNode(node, createTextNode(text));
  return [node];
}

function createTemplate(): TemplateLike {
  const content = {
    childNodes: [] as NodeMirror[],
    get firstChild() {
      return this.childNodes[0] ?? null;
    },
  };
  let current = "";
  return {
    content,
    get innerHTML() {
      return current;
    },
    set innerHTML(value: string) {
      current = value;
      content.childNodes = parseTemplateHtml(value);
    },
  };
}

function createPocketDocument(): PocketDocumentLike {
  return {
    createElement(tag: string) {
      return tag === "template" ? createTemplate() : createElement(tag.toLowerCase());
    },
    createElementNS(_namespace: string, tag: string) {
      return createElement(tag.toLowerCase());
    },
    createTextNode(value = "") {
      return createTextNode(value);
    },
    createComment(value = "") {
      return createCommentNode(value);
    },
    querySelector() {
      return null;
    },
    addEventListener() {},
    removeEventListener() {},
  };
}

function makeDomClass(predicate: (value: unknown) => boolean): unknown {
  return class {
    static [Symbol.hasInstance](value: unknown): boolean {
      return predicate(value);
    }
  };
}

function installDomClass(
  target: Record<string, unknown>,
  name: "Node" | "Element" | "HTMLElement" | "Text" | "Comment",
  predicate: (value: unknown) => boolean,
): void {
  const existing = target[name];
  if (!existing) {
    target[name] = makeDomClass(predicate);
    return;
  }
  if (typeof existing !== "function") return;
  const nativeHasInstance = Function.prototype[Symbol.hasInstance].bind(existing);
  try {
    Object.defineProperty(existing, Symbol.hasInstance, {
      configurable: true,
      value(value: unknown) {
        return predicate(value) || nativeHasInstance(value);
      },
    });
  } catch {
    // Some hosts may lock native constructors. In that case QuickJS still uses
    // the synthetic classes above, and browser DOM nodes keep their native path.
  }
}

export function installVueVaporDom(): void {
  installNativeDom();
  const g = globalThis as unknown as {
    document?: unknown;
    Node?: unknown;
    Element?: unknown;
    HTMLElement?: unknown;
    Text?: unknown;
    Comment?: unknown;
    window?: unknown;
    __pocketDocument?: PocketDocumentLike;
  };

  installDomClass(g as Record<string, unknown>, "Node", isNativeNode);
  installDomClass(g as Record<string, unknown>, "Element", (value) => isNativeNode(value) && value.domNodeType === 1);
  if (!g.HTMLElement) g.HTMLElement = g.Element;
  else installDomClass(g as Record<string, unknown>, "HTMLElement", (value) => isNativeNode(value) && value.domNodeType === 1);
  installDomClass(g as Record<string, unknown>, "Text", (value) => isNativeNode(value) && value.domNodeType === 3);
  installDomClass(g as Record<string, unknown>, "Comment", (value) => isNativeNode(value) && value.domNodeType === 8);
  if (!g.window) g.window = globalThis;

  // The browser HostWeb and the PocketJS guest share one JavaScript global,
  // but they must not share a DOM. Vue Vapor's compiled guest references this
  // facade through a build-time `document` alias; the real browser document
  // remains available to engine.js for its canvas and controls.
  g.__pocketDocument = createPocketDocument();
  if (!g.document) g.document = g.__pocketDocument;
}
