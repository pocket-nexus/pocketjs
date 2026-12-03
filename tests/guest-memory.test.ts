// What a guest keeps per native node: a QuickJS heap on a board with 8 MB of
// PSRAM holds a few thousand of them.
import { beforeEach, expect, test } from "bun:test";
import { createRoot, createSignal, getOwner } from "solid-js";
import { dispatchFrame } from "../framework/src/frame-dispatch.ts";
import { installHost, type HostOps } from "../framework/src/host.ts";
import { createElement, createTextNode, decorateNativeNode, insertNode, isNativeNode, type NodeMirror } from "../framework/src/native-tree.ts";
import { Image, View } from "../framework/src/primitives.ts";
import { setStyleResolver } from "../framework/src/renderer.ts";

const props: unknown[][] = [];
beforeEach(() => {
  props.length = 0;
  let id = 1;
  const ops = new Proxy({ createNode: () => ++id } as Record<string, unknown>, {
    get: (target, name) => target[name as string] ?? ((...args: unknown[]) => { props.push([name, ...args]); }),
  });
  installHost({ ops: ops as unknown as HostOps, kind: "injected", target: "injected", strict: false });
  setStyleResolver(name => name.length);
});

test("a native node owns its data; its DOM-shaped members are shared", () => {
  const node = createElement("view") as NodeMirror & Record<string, any>, text = createTextNode("a") as NodeMirror & Record<string, any>;
  expect(Object.getOwnPropertyNames(node).sort()).toEqual(["children", "domNodeType", "domTag", "id", "parent", "type"]);
  expect(isNativeNode(node)).toBe(true);
  node.appendChild(text);
  expect([node.firstChild, node.lastChild, text.parentNode, text.nextSibling]).toEqual([text, text, node, null]);
  expect([node.nodeName, text.nodeName, node.nodeType, text.nodeType, node.textContent]).toEqual(["VIEW", "#text", 1, 3, "a"]);
  // A style object is a node's own.
  node.style.cssText = "x";
  expect((createElement("view") as any).style.cssText).toBeUndefined();
  const plain = decorateNativeNode({ id: 90, type: 0, parent: null, children: [] }) as NodeMirror & Record<string, any>;
  expect([isNativeNode(plain), plain.hasChildNodes()]).toEqual([true, false]);
});

test("a component creates computations for its dynamic props only", () => {
  const computations = (create: () => unknown) => createRoot(dispose => {
    create();
    const count = ((getOwner() as any).owned ?? []).length;
    dispose();
    return count;
  });
  expect(computations(() => Image({ class: "a", src: "b" }))).toBe(0);
  expect(computations(() => View({ get class() { return "a"; }, focusable: true }))).toBe(1);
  expect(computations(() => View({ get class() { return "a"; }, get children() { return undefined; }, ref: () => {} }))).toBe(3);
});

test("dynamic and static props reach the host", () => {
  const [name, setName] = createSignal("one");
  let node: NodeMirror | undefined;
  const dispose = createRoot(end => {
    View({ get class() { return name(); }, focusable: true, ref: (value: NodeMirror) => { node = value; } });
    return end;
  });
  expect(node).toBeDefined();
  const styles = () => props.filter(([op]) => op === "setStyle").map(call => call[2]);
  expect(styles()).toEqual([3]);
  setName("three");
  expect(styles()).toEqual([3, 5]);
  dispose();
});

test("deferred presses run in document order", () => {
  const root = createElement("view"), first = createElement("view"), second = createElement("view");
  Object.defineProperty(root, "isConnected", { value: true });
  for (const node of [first, second]) Object.defineProperty(node, "isConnected", { value: true });
  insertNode(root, first); insertNode(root, second);
  const order: string[] = [];
  dispatchFrame({ callbacks: [], placed: [[() => { order.push("second"); }, second], [() => { order.push("first"); }, first]] }, 0, (_node, invoke) => invoke());
  expect(order).toEqual(["first", "second"]);
});
