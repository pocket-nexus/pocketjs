import { ENUMS } from "../../contracts/spec/spec.ts";
import { cancelGestureRegions } from "./gesture-core.ts";
import { pushFocusScope } from "./input.ts";
import { createElement, insertNode, setProp, type NodeMirror } from "./native-tree.ts";

let overlayRoot: NodeMirror | null = null;

export function setOverlayRoot(root: NodeMirror | null): void {
  overlayRoot = root;
}

export function getOverlayRoot(): NodeMirror {
  if (!overlayRoot) {
    throw new Error("PocketJS: overlay root is not installed");
  }
  return overlayRoot;
}

/** Opposing insets follow the surface on resize. Only the contents own hits. */
export function createPortalHost(parent: NodeMirror): NodeMirror {
  const host = createElement("view");
  setProp(host, "style", {
    posType: ENUMS.PosType.Absolute,
    insetT: 0, insetR: 0, insetB: 0, insetL: 0,
    zIndex: 1000,
    hitPass: 1,
  });
  insertNode(parent, host);
  return host;
}

/** Keep both renderers' mounted modal, focus scope and button block in sync. */
export function createModalFrame(
  frameClass: unknown,
  panelClass: unknown,
  blockButtons: () => () => void,
) {
  const frame = createElement("view");
  const backdrop = createElement("view");
  const panel = createElement("view");
  setProp(frame, "class", frameClass ?? "absolute inset-0 z-50 flex-col items-center justify-center");
  setProp(frame, "style", { hitPass: 1 });
  setProp(backdrop, "class", "absolute inset-0 bg-slate-950");
  setProp(panel, "class", panelClass ?? "flex-col gap-2 w-[328] p-3 rounded-xl shadow-lg bg-white border-slate-200");
  insertNode(frame, backdrop);
  insertNode(frame, panel);

  let release: (() => void) | undefined;
  function dispose() {
    release?.();
    release = undefined;
  }
  function setOpen(visible: boolean) {
    setProp(frame, "style", { display: visible ? ENUMS.Display.Flex : ENUMS.Display.None });
    setProp(backdrop, "style", { opacity: visible ? 0.62 : 0 });
    setProp(panel, "style", { opacity: visible ? 1 : 0, translateY: 0, scale: 1 });
    if (!visible) dispose();
    else if (!release) {
      cancelGestureRegions(frame, "modal");
      const unblock = blockButtons();
      const restore = pushFocusScope(panel);
      release = () => { restore(); unblock(); };
    }
  }
  return { frame, panel, setOpen, dispose };
}
