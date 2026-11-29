// Octane flavor of the kinetic scroller. The six-state machine lives in
// kinetics-core.ts (framework-neutral); createScroller() uses a plain cell
// so it can be stored inside useRef() and stepped from useFrame() without
// triggering full component re-renders on every scroll tick.

import { BTN } from "../../contracts/spec/spec.ts";
import { analogY } from "./analog.ts";
import { useFrame } from "./frame-octane.tsx";
import {
  createScrollerWith,
  type DpadScrollOptions,
  type Scroller,
  type ScrollerOptions,
} from "./kinetics-core.ts";

export type { Scroller, DpadScrollOptions, ScrollerOptions, ScrollerState } from "./kinetics-core.ts";

export function createScroller(opts: ScrollerOptions): Scroller {
  return createScrollerWith((initial) => {
    let value = initial;
    return [() => value, (next) => { value = next; }] as const;
  }, opts);
}

export function useDpadScroll(s: Scroller, o: DpadScrollOptions = {}): void {
  const step = o.stepPx ?? 6;
  const nubStep = o.nubPx ?? 10;
  useFrame((buttons) => {
    if (o.active && !o.active()) return;
    if (buttons & BTN.UP) s.nudge(-step);
    if (buttons & BTN.DOWN) s.nudge(step);
    const nub = analogY();
    if (nub !== 0) s.nudge(nub * nubStep);
  });
}
