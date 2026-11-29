// Octane flavor of the gesture layer. The recognizer machinery lives in
// gesture-core.ts (framework-neutral); this module wraps attachGesture() in
// an Octane effect with ref-forwarded options so handlers always observe the
// latest component state without tearing down active contacts on re-render.

import { useEffect, useRef } from "octane";
import {
  attachGesture,
  type GestureHandle,
  type GestureOptions,
} from "./gesture-core.ts";

export type {
  GestureContact,
  GestureHandle,
  GestureOptions,
  GesturePhase,
  GesturePinch,
  GestureRegion,
} from "./gesture-core.ts";
export { __runGestures, attachGesture, pushTouchBlock, resetGestures } from "./gesture-core.ts";

/** attachGesture scoped to the current Octane component's mount lifetime. */
export function useGesture(opts: GestureOptions): void {
  const latest = useRef(opts);
  latest.current = opts;
  useEffect(() => {
    const initial = latest.current;
    const forwarded: GestureOptions = {
      surface: initial.surface,
      axis: initial.axis,
      tapSlop: initial.tapSlop,
      panSlop: initial.panSlop,
      pinchSlop: initial.pinchSlop,
      longPressSeconds: initial.longPressSeconds,
      allowWhenBlocked: initial.allowWhenBlocked,
      ...(initial.region
        ? {
            region: {
              ...(initial.region.node ? { node: () => latest.current.region?.node?.() } : {}),
              ...(initial.region.rect ? { rect: () => latest.current.region?.rect?.() } : {}),
            },
          }
        : {}),
      ...(initial.onDown ? { onDown: (c) => latest.current.onDown?.(c) } : {}),
      ...(initial.onMove ? { onMove: (c) => latest.current.onMove?.(c) } : {}),
      ...(initial.onUp ? { onUp: (c) => latest.current.onUp?.(c) } : {}),
      ...(initial.onCancel ? { onCancel: (c) => latest.current.onCancel?.(c) } : {}),
      ...(initial.onTap ? { onTap: (c) => latest.current.onTap?.(c) } : {}),
      ...(initial.onLongPress ? { onLongPress: (c) => latest.current.onLongPress?.(c) } : {}),
      ...(initial.onPanStart ? { onPanStart: (c) => latest.current.onPanStart?.(c) } : {}),
      ...(initial.onPanMove ? { onPanMove: (c) => latest.current.onPanMove?.(c) } : {}),
      ...(initial.onPanEnd ? { onPanEnd: (c) => latest.current.onPanEnd?.(c) } : {}),
      ...(initial.onPinchStart ? { onPinchStart: (p) => latest.current.onPinchStart?.(p) } : {}),
      ...(initial.onPinchMove ? { onPinchMove: (p) => latest.current.onPinchMove?.(p) } : {}),
      ...(initial.onPinchEnd ? { onPinchEnd: (p) => latest.current.onPinchEnd?.(p) } : {}),
    };
    const handle = attachGesture(forwarded);
    return () => handle.dispose();
  }, []);
}

/** Alias matching Solid/Vue Vapor's createGesture name; calls attachGesture directly
 *  (caller disposes) or use useGesture() inside an Octane component body. */
export function createGesture(opts: GestureOptions): GestureHandle {
  return attachGesture(opts);
}
