import { isConnected, isNativeNode } from "./native-roots.ts";
import type { NodeMirror } from "./native-tree.ts";

/** A mount-owned node slot. The callable shape is accepted by both view renderers. */
export interface NodeSlot {
  (node: NodeMirror | null): void;
  current: NodeMirror | null;
  readonly __pocketNodeRef: true;
}
const references = new WeakMap<NodeMirror, Set<NodeSlot>>();
export function createNodeRef(): NodeSlot {
  let value: NodeMirror | null = null;
  const slot = ((node: NodeMirror | null) => { slot.current = node; }) as NodeSlot;
  Object.defineProperties(slot, {
    __pocketNodeRef: { value: true },
    current: {
      get: () => value && (isConnected(value) || !isNativeNode(value)) ? value : null,
      set: (node: NodeMirror | null) => {
        if (value) references.get(value)?.delete(slot);
        value = node;
        if (node) { let slots = references.get(node); if (!slots) references.set(node, slots = new Set()); slots.add(slot); }
      },
    },
  });
  return slot;
}
export function clearNodeReferences(node: NodeMirror): void {
  const children = node.children;
  for (let i = 0; i < children.length; i++) clearNodeReferences(children[i]!);
  const slots = references.get(node);
  if (!slots) return;
  for (const slot of slots) slot.current = null;
  references.delete(node);
}
