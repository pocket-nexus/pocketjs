// The roots of the native tree. A module of its own: the frame loop and node
// references ask whether a node is connected, and native-tree.ts imports both.
import type { NodeMirror } from "./native-tree.ts";

/** The primary root and the host-created ones (an auxiliary display): they
 *  share the node arena and are not each other's children. */
export const nativeRoots = new Set<NodeMirror>();

/** Whether a node is below a root: the tree still holds it. */
export function isConnected(node: NodeMirror): boolean {
  for (let current: NodeMirror | null = node; current; current = current.parent) if (nativeRoots.has(current)) return true;
  return false;
}

const NATIVE_NODE = Symbol.for("pocketjs.native-node");
/** Marks the prototype of native nodes. */
export function markNativeNode(prototype: object): void { Object.defineProperty(prototype, NATIVE_NODE, { value: true }); }
export function isNativeNode(value: unknown): value is NodeMirror {
  return !!value && typeof value === "object" && (value as Record<symbol, unknown>)[NATIVE_NODE] === true;
}
