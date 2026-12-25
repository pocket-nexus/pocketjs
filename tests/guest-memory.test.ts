// What a guest keeps per native node: a QuickJS heap on a board with 8 MB of
// PSRAM holds a few thousand of them.
import { beforeEach, expect, test } from "bun:test";
import { createRoot, createSignal, getOwner } from "solid-js";
import { dispatchFrame } from "../framework/src/frame-dispatch.ts";
import { installHost, type HostOps } from "../framework/src/host.ts";
import { adoptNativeRoot, createElement, decorateNativeNode, insertNode, isNativeNode, type NodeMirror } from "../framework/src/native-tree.ts";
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

test("a native node of a Solid guest is its data", () => {
  const node = createElement("view") as NodeMirror & Record<string, any>;
  expect(Object.getOwnPropertyNames(node).sort()).toEqual(["children", "id", "parent", "type"]);
  expect([isNativeNode(node), node.appendChild, node.firstChild]).toEqual([true, undefined, undefined]);
  expect(isNativeNode(decorateNativeNode({ id: 90, type: 0, parent: null, children: [] }))).toBe(true);
});

test("Vue and the adapter SDK add the DOM-shaped members and fields", async () => {
  // In a process of its own: the extension stays installed.
  const script = `
    import { installHost } from "./framework/src/host.ts";
    import { createElement, createTextNode } from "./framework/src/adapter.ts";
    let id = 1;
    installHost({ ops: new Proxy({}, { get: (_, name) => name === "createNode" ? () => ++id : () => {} }), kind: "injected", target: "injected", strict: false });
    const node = createElement("view"), text = createTextNode("a");
    node.appendChild(text);
    node.setAttribute("data-x", 1);
    node.style.cssText = "x";
    console.log(JSON.stringify([node.firstChild === text, text.parentNode === node, node.nodeName, text.nodeName, node.nodeType, text.domNodeType, node.textContent,
      node.getAttribute("data-x"), node.cloneNode(true).textContent, createElement("view").style.cssText === undefined, Object.hasOwn(node, "appendChild")]));`;
  const run = Bun.spawn([process.execPath, "--conditions=browser", "-e", script], { stdout: "pipe", stderr: "pipe" });
  expect([await new Response(run.stderr).text(), JSON.parse(await new Response(run.stdout).text())])
    .toEqual(["", [true, true, "VIEW", "#text", 1, 3, "a", "1", "a", true, false]]);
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
  const root = adoptNativeRoot(70), first = createElement("view"), second = createElement("view");
  insertNode(root, first); insertNode(root, second);
  const order: string[] = [];
  dispatchFrame({ callbacks: [], placed: [[() => { order.push("second"); }, second], [() => { order.push("first"); }, first]] }, 0, (_node, invoke) => invoke());
  expect(order).toEqual(["first", "second"]);
});
