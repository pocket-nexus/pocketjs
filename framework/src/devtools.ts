// Pocket DevTools runtime shim (docs/DEVTOOLS.md). Compiled into every bundle;
// when no transport is present the per-frame cost is one branch + one ring
// write (the always-on flight recorder). Framework-agnostic: shared by the
// Solid and Vue Vapor variants (no solid-js imports here — the <Named>
// wrapper lives in components.ts).
//
// The shim wraps the composed frame handler (index.ts render()):
//   poll transport -> flush outbox -> (paused ? maybe step : record + frame)
// Hosts keep calling globalThis.frame while paused, so commands (resume/
// step/inspect/eval) stay live inside a frozen world — the core side of the
// freeze is ui.debugPause (spec op 21).

import type { AxisDelta } from "./relative-axis.ts";
import { __takeAxisDeltas, EMPTY_AXIS_DELTAS } from "./relative-axis.ts";
import { __copyMotionState, __takeMotionState, type MotionState } from "./motion.ts";
import type { TextEventRecord } from "./text-input.ts";
import type { PointerRecord } from "./pointer.ts";
import { ANALOG_CENTER } from "../../contracts/spec/spec.ts";
import type { HostOps } from "./host.ts";
import { rootMirror, setTreeMutationHook, tagName, type NodeMirror } from "./native-tree.ts";
import { getAuxiliarySurfaceRoots, hasAuxiliarySurface } from "./display.ts";

export interface DevtoolsTransport {
  /** Ship one JSON line to the panel(s). */
  send(line: string): void;
  /** Next inbound chunk (may batch several newline-separated lines). */
  recv(): string | null | undefined;
  /** Poll cadence in frames (PSP mailbox IO is a few USB round trips). */
  everyFrames?: number;
  /** Whether a panel is attached now. Absent means always. While it returns
   *  false the shim sends no tree or stats snapshots and no console lines;
   *  the first frame after a panel attaches sends the tree. */
  listening?: () => boolean;
  /** A host that carries console lines apart from a panel: every console
   *  line goes here, whether a panel listens or not. */
  log?: (level: string, text: string) => void;
}

/** Input tape: the complete session input, RLE-encoded (docs/DEVTOOLS.md §4). */
export interface Tape {
  v: 1 | 2 | 3 | 4 | 5;
  app?: string;
  /** Total frames represented by `masks`. */
  frames: number;
  /** [buttonMask, runLength] pairs, in order. */
  masks: [number, number][];
  /** [packedAnalog, runLength] pairs (spec ANALOG_CENTER packing), same total
   *  frame count as `masks`. Omitted when the whole session held center —
   *  pre-analog tapes stay byte-identical and replay as center. */
  analog?: [number, number][];
  /** Optional right-stick RLE track; omitted on hosts without a right stick. */
  rightAnalog?: [number, number][];
  /** v2: sparse touch track — [frameIndex (relative to the tape start),
   *  packed contacts] entries for exactly the frames that HAD contacts
   *  (touch.ts __packTouch words). Contacts vary per frame during a drag, so
   *  RLE degenerates; sparse-by-frame costs zero bytes on idle frames. A
   *  touch-free session exports v:1 with no track — byte-identical to
   *  pre-touch tapes — and replays every frame as no-contacts. */
  touch?: [number, number[]][];
  /** v3: sparse lane parallel to `touch`; 0 = primary, 1 = auxiliary.
   * Omitted contacts belong to primary, preserving every v1/v2 tape. */
  touchSurfaces?: [number, number[]][];
  /** v4: sparse hardware-neutral relative-axis deltas, in millidegrees. */
  axes?: [number, AxisDelta[]][];
  /** v5: sparse fused motion estimates, one per frame whose host delivered
   *  one; every other frame replays with no estimate. */
  motion?: [number, MotionState][];
  /** Absolute frame index of masks[0] (0 unless the ring wrapped). */
  startFrame?: number;
}

/** Flight-recorder capacity: 10 min at 60 fps ≈ 72 KB of u16 masks. */
const TAPE_CAP = 36000;
/** Frames kept once a motion estimate arrives and no debugger is attached:
 *  each estimate is a heap object, and a microcontroller guest has 2 MB. */
const MOTION_TAPE_CAP = 600;
const TOUCH_CHUNK_BITS = 7;
const TOUCH_CHUNK_SIZE = 1 << TOUCH_CHUNK_BITS;
interface TouchPage {
  /** Zero is absent; length + 1 also preserves an explicit empty surface lane. */
  sizes: Uint8Array;
  words: Float64Array | Uint8Array;
  stride: number;
  occupied: number;
}
interface TouchRing {
  pages: (TouchPage | undefined)[];
  pageCount: number;
  surfaces: boolean;
}

function createTouchRing(surfaces = false): TouchRing {
  return { pages: [], pageCount: 0, surfaces };
}

function writeTouch(ring: TouchRing, at: number, value: readonly number[] | null, limit: number): void {
  const page = at >>> TOUCH_CHUNK_BITS;
  const slot = at & (TOUCH_CHUNK_SIZE - 1);
  let chunk = ring.pages[page];
  if (!value) {
    if (chunk?.sizes[slot]) {
      chunk.sizes[slot] = 0;
      if (--chunk.occupied === 0) {
        ring.pages[page] = undefined;
        if (--ring.pageCount === 0) ring.pages = [];
      }
    }
    return;
  }
  const length = Math.min(value.length, limit);
  if (!chunk) {
    let stride = 1;
    while (stride < length) stride *= 2;
    chunk = ring.pages[page] = {
      sizes: new Uint8Array(TOUCH_CHUNK_SIZE),
      // C guests supply signed packed words; other hosts supply unsigned words.
      // Float64 keeps both representations intact in exported tapes.
      words: ring.surfaces ? new Uint8Array(TOUCH_CHUNK_SIZE * stride) : new Float64Array(TOUCH_CHUNK_SIZE * stride),
      stride,
      occupied: 0,
    };
    ring.pageCount++;
  } else if (length > chunk.stride) {
    let stride = chunk.stride;
    while (stride < length) stride *= 2;
    const words = ring.surfaces ? new Uint8Array(TOUCH_CHUNK_SIZE * stride) : new Float64Array(TOUCH_CHUNK_SIZE * stride);
    for (let frame = 0; frame < TOUCH_CHUNK_SIZE; frame++) {
      for (let word = 0; word < chunk.sizes[frame] - 1; word++) {
        words[frame * stride + word] = chunk.words[frame * chunk.stride + word];
      }
    }
    chunk.words = words;
    chunk.stride = stride;
  }
  if (!chunk.sizes[slot]) chunk.occupied++;
  chunk.sizes[slot] = length + 1;
  for (let word = 0; word < length; word++) {
    chunk.words[slot * chunk.stride + word] = ring.surfaces ? (value[word] === 1 ? 1 : 0) : value[word];
  }
}

function readTouch(ring: TouchRing, at: number): number[] | null {
  const chunk = ring.pages[at >>> TOUCH_CHUNK_BITS];
  const slot = at & (TOUCH_CHUNK_SIZE - 1);
  const size = chunk?.sizes[slot];
  if (!size) return null;
  const value = new Array<number>(size - 1);
  for (let word = 0; word < value.length; word++) value[word] = chunk!.words[slot * chunk!.stride + word];
  return value;
}
const TREE_THROTTLE = 30; // min frames between tree snapshots
const STATS_EVERY = 30;

interface DevtoolsState {
  ops: HostOps | null;
  transport: DevtoolsTransport | null;
  app: string | undefined;
  frame: number; // frames actually executed (== core frame counter)
  // tape ring (masks + packed analog + touch share indices/start/len)
  tape: Uint16Array;
  /** Allocated at the first frame whose stick is off center, like the right stick's. */
  tapeAnalog: Uint16Array | null;
  tapeRightAnalog: Uint16Array | null;
  /** Packed pages cover 128 frames and grow their word stride with contact
   *  count. A page is released when its last recorded frame expires. */
  tapeTouch: TouchRing | null;
  tapeTouchSurfaces: TouchRing | null;
  tapeAxes: (AxisDelta[] | null)[] | null;
  tapeMotion: (MotionState | null)[] | null;
  tapeStart: number; // ring index of the oldest frame
  tapeLen: number;
  tapeFirstFrame: number; // absolute frame index of the oldest entry
  // replay
  replayMasks: Uint16Array | null;
  replayAnalog: Uint16Array | null;
  replayRightAnalog: Uint16Array | null;
  replayTouch: (number[] | undefined)[] | null;
  replayTouchSurfaces: (number[] | undefined)[] | null;
  replayAxes: (AxisDelta[] | undefined)[] | null;
  replayMotion: (MotionState | undefined)[] | null;
  replayAt: number;
  // pause
  paused: boolean;
  stepQueued: number;
  // inspect
  inspectReportId: number | null; // report rect on the next wrapper call
  inspectAskedAt: number; // hostCalls stamp, for the never-painted timeout
  // tree
  treeDirty: boolean;
  treeSentAt: number;
  saidHello: boolean;
  /** A panel was listening after the previous frame (see `listening`). */
  panelAttached: boolean;
  /** Wrapper invocations — advances even while paused (poll cadence must
   *  not freeze with the world, or resume could never arrive on PSP). */
  hostCalls: number;
}

const state: DevtoolsState = {
  ops: null,
  transport: null,
  app: undefined,
  frame: 0,
  tape: new Uint16Array(TAPE_CAP),
  tapeAnalog: null,
  tapeRightAnalog: null,
  tapeTouch: null,
  tapeTouchSurfaces: null,
  tapeAxes: null,
  tapeMotion: null,
  tapeStart: 0,
  tapeLen: 0,
  tapeFirstFrame: 0,
  replayMasks: null,
  replayAnalog: null,
  replayRightAnalog: null,
  replayTouch: null,
  replayTouchSurfaces: null,
  replayAxes: null,
  replayMotion: null,
  replayAt: 0,
  paused: false,
  stepQueued: 0,
  inspectReportId: null,
  inspectAskedAt: 0,
  treeDirty: true,
  treeSentAt: -TREE_THROTTLE,
  saidHello: false,
  panelAttached: false,
  hostCalls: 0,
};

// ---------------------------------------------------------------------------
// wiring
// ---------------------------------------------------------------------------

/**
 * Install the shim for this mount. Called by render() after the host is
 * up. Transport resolution order: an injected `globalThis.
 * __pocketDevtoolsTransport` (browser host, tests, tools/tape.ts), else
 * the PSP mailbox bindings on the ui namespace (programs/psp/src/dbg.rs).
 */
export function initDevtools(ops: HostOps): void {
  // QuickJS (Solid path) ships no console at all — app code calling
  // console.log must never throw, transport or not. The bridge upgrades
  // these to channel mirrors when one attaches.
  const g = globalThis as unknown as { console?: Record<string, (...a: unknown[]) => void> };
  if (!g.console) g.console = { log() {}, warn() {}, error() {} };
  state.ops = ops;
  state.frame = 0;
  state.tapeStart = 0;
  state.tapeLen = 0;
  state.tapeFirstFrame = 0;
  state.tapeTouch = null;
  state.tapeAnalog = null;
  state.tapeRightAnalog = null;
  state.tapeTouchSurfaces = null;
  state.tapeAxes = null;
  state.tapeMotion = null;
  state.replayMasks = null;
  state.replayAnalog = null;
  state.replayRightAnalog = null;
  state.replayTouch = null;
  state.replayTouchSurfaces = null;
  state.replayAxes = null;
  state.replayMotion = null;
  state.paused = false;
  state.stepQueued = 0;
  state.inspectReportId = null;
  state.inspectAskedAt = 0;
  state.treeDirty = true;
  state.treeSentAt = -TREE_THROTTLE;
  state.saidHello = false;
  state.panelAttached = false;
  state.hostCalls = 0;
  state.app = (globalThis as { __pocketApp?: string }).__pocketApp;

  const injected = (globalThis as { __pocketDevtoolsTransport?: DevtoolsTransport })
    .__pocketDevtoolsTransport;
  if (injected) {
    state.transport = injected;
  } else if (ops.__dbgActive?.() && ops.__dbgPoll && ops.__dbgSend) {
    state.transport = {
      send: (l) => ops.__dbgSend!(l),
      recv: () => ops.__dbgPoll!(),
      everyFrames: 10,
      listening: ops.__dbgConnected ? () => ops.__dbgConnected!() : undefined,
      log: ops.__dbgLog ? (level, text) => ops.__dbgLog!(level, text) : undefined,
    };
  } else {
    state.transport = null;
  }

  if (state.transport) {
    setTreeMutationHook(() => {
      state.treeDirty = true;
    });
  } else {
    setTreeMutationHook(null);
  }
  bridgeConsole();

  // Manual/eval access (also the REPL's own handle into the shim).
  (globalThis as Record<string, unknown>).__pocketDevtools = api;
}

/** Wrap the composed frame handler (render()'s input+hooks+sweep closure). */
export function wrapFrameHandler(
  h: (
    buttons: number,
    analog: number,
    touches?: readonly number[],
    hits?: readonly number[],
    touchSurfaces?: readonly number[],
    rightAnalog?: number,
    axisDeltas?: readonly AxisDelta[],
    motion?: MotionState | null,
    text?: readonly TextEventRecord[],
    pointer?: PointerRecord | null,
    touchPositions?: readonly number[],
  ) => void,
): (
  buttons: number,
  analog?: number,
  touches?: readonly number[],
  hits?: readonly number[],
  touchSurfaces?: readonly number[],
  rightAnalog?: number,
  axisDeltas?: readonly AxisDelta[],
  motion?: MotionState | null,
  text?: readonly TextEventRecord[],
  pointer?: PointerRecord | null,
  touchPositions?: readonly number[],
) => void {
  return (
    buttons: number,
    analogArg?: number,
    touchArg?: readonly number[],
    hitsArg?: readonly number[],
    touchSurfacesArg?: readonly number[],
    rightAnalogArg?: number,
    axisDeltasArg?: readonly AxisDelta[],
    motionArg?: MotionState | null,
    textArg?: readonly TextEventRecord[],
    pointerArg?: PointerRecord | null,
    touchPositionsArg?: readonly number[],
  ) => {
    state.hostCalls++;
    if (state.transport) {
      pollTransport();
      flushInspectReport();
    }
    let mask = buttons;
    let analog = analogArg === undefined ? ANALOG_CENTER : analogArg & 0xffff;
    let rightAnalog = rightAnalogArg === undefined ? ANALOG_CENTER : rightAnalogArg & 0xffff;
    let touch = touchArg;
    let hits = hitsArg;
    let touchSurfaces = touchSurfacesArg;
    let axisDeltas = axisDeltasArg;
    let motion = motionArg;
    let pointer = pointerArg;
    let touchPositions = touchPositionsArg;
    if (state.replayMasks) {
      if (state.replayAt < state.replayMasks.length) {
        // Paused host polls must not consume queued replay input.
        if (state.paused && state.stepQueued <= 0) return;
        axisDeltas = state.replayAxes?.[state.replayAt] ?? EMPTY_AXIS_DELTAS;
        motion = state.replayMotion?.[state.replayAt] ?? null; // null: no estimate, never the live one
        mask = state.replayMasks[state.replayAt];
        analog = state.replayAnalog ? state.replayAnalog[state.replayAt] : ANALOG_CENTER;
        rightAnalog = state.replayRightAnalog ? state.replayRightAnalog[state.replayAt] : ANALOG_CENTER;
        // Replay owns EVERY input track: live hardware touch must not leak
        // into the deterministic tape. A v1 tape (no touch track) replays
        // every frame as no-contacts.
        touch = state.replayTouch ? state.replayTouch[state.replayAt] : undefined;
        touchSurfaces = state.replayTouchSurfaces
          ? state.replayTouchSurfaces[state.replayAt]
          : undefined;
        // Hit facts are DERIVED, not recorded: the host resolved them for the
        // LIVE contacts, so they cannot describe the tape's. Dropping them
        // sends the gesture layer down its deterministic query fallback
        // (op 42/27 against the same committed layout — the same answer the
        // recording host computed).
        hits = undefined;
        // The tape holds no pointer track: live hover and scrolling stay
        // out of the replay. Its touch words carry whole-pixel coordinates,
        // so the live exact positions stay out too.
        pointer = null;
        touchPositions = undefined;
        state.replayAt++;
      } else {
        state.replayMasks = null; // tape exhausted: back to live input
        state.replayAnalog = null;
        state.replayRightAnalog = null;
        state.replayTouch = null;
        state.replayTouchSurfaces = null;
        state.replayAxes = null;
        state.replayMotion = null;
        send({ t: "replayDone", frame: state.frame });
      }
    }
    if (state.paused) {
      if (state.stepQueued <= 0) return; // frozen (core froze via debugPause)
      state.stepQueued--;
      state.ops?.debugStep?.(); // arm exactly one core tick
    }
    axisDeltas = __takeAxisDeltas(axisDeltas);
    motion = __takeMotionState(motion);
    recordMask(mask, analog, touch, touchSurfaces, rightAnalog, axisDeltas, motion);
    state.frame++;
    try {
      h(mask, analog, touch, hits, touchSurfaces, rightAnalog, axisDeltas, motion, textArg, pointer, touchPositions);
    } catch (e) {
      send({
        t: "error",
        frame: state.frame,
        message: e instanceof Error ? e.message : String(e),
        stack: e instanceof Error ? e.stack : undefined,
      });
      throw e;
    }
    if (state.transport) afterFrame();
  };
}

// ---------------------------------------------------------------------------
// tape
// ---------------------------------------------------------------------------

function recordMask(
  mask: number,
  analog: number,
  touch?: readonly number[],
  touchSurfaces?: readonly number[],
  rightAnalog?: number,
  axisDeltas?: readonly AxisDelta[],
  motion?: MotionState | null,
): void {
  const axes = axisDeltas?.length ? axisDeltas.map(value => ({ ...value })) : null;
  if (axes && !state.tapeAxes) state.tapeAxes = new Array<AxisDelta[] | null>(TAPE_CAP).fill(null);
  if (motion && !state.tapeMotion) state.tapeMotion = new Array<MotionState | null>(state.transport ? TAPE_CAP : MOTION_TAPE_CAP).fill(null);
  if (analog !== ANALOG_CENTER && !state.tapeAnalog) state.tapeAnalog = new Uint16Array(TAPE_CAP).fill(ANALOG_CENTER);
  const right = rightAnalog ?? ANALOG_CENTER;
  if (right !== ANALOG_CENTER && !state.tapeRightAnalog) state.tapeRightAnalog = new Uint16Array(TAPE_CAP).fill(ANALOG_CENTER);
  // writeTouch copies the words into pages before a host can reuse its buffer.
  const contacts = touch && touch.length > 0 ? touch : null;
  const contactCount = Math.min(contacts?.length ?? 0, 16);
  if (contacts && !state.tapeTouch) {
    state.tapeTouch = createTouchRing();
  }
  const surfaces = contacts && touchSurfaces ? touchSurfaces : null;
  if (surfaces && !state.tapeTouchSurfaces) {
    for (let word = 0; word < Math.min(surfaces.length, contactCount); word++) {
      if (surfaces[word] === 1) { state.tapeTouchSurfaces = createTouchRing(true); break; }
    }
  }
  const motionCap = state.tapeMotion?.length ?? 0;
  const limit = motionCap || TAPE_CAP;
  if (state.tapeLen >= limit) {
    const drop = state.tapeLen - limit + 1;
    // Frees what the frames that leave the tape hold.
    for (let frame = 0; frame < drop; frame++) {
      const gone = (state.tapeStart + frame) % TAPE_CAP;
      if (state.tapeTouch) writeTouch(state.tapeTouch, gone, null, 0);
      if (state.tapeTouchSurfaces) writeTouch(state.tapeTouchSurfaces, gone, null, 0);
      if (state.tapeAxes) state.tapeAxes[gone] = null;
    }
    state.tapeStart = (state.tapeStart + drop) % TAPE_CAP;
    state.tapeFirstFrame += drop;
    state.tapeLen -= drop;
  }
  const at = (state.tapeStart + state.tapeLen) % TAPE_CAP;
  state.tape[at] = mask;
  if (state.tapeAnalog) state.tapeAnalog[at] = analog;
  if (state.tapeRightAnalog) state.tapeRightAnalog[at] = right;
  if (state.tapeTouch) writeTouch(state.tapeTouch, at, contacts, contactCount);
  if (state.tapeTouchSurfaces) writeTouch(state.tapeTouchSurfaces, at, surfaces, contactCount);
  if (state.tapeAxes) state.tapeAxes[at] = axes;
  if (state.tapeMotion) state.tapeMotion[(state.tapeFirstFrame + state.tapeLen) % motionCap] = motion ?? null;
  state.tapeLen++;
}

function rlePairs(ring: Uint16Array): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < state.tapeLen; i++) {
    const v = ring[(state.tapeStart + i) % TAPE_CAP];
    const last = out[out.length - 1];
    if (last && last[0] === v) last[1]++;
    else out.push([v, 1]);
  }
  return out;
}

function exportTape(): Tape {
  const tape: Tape = {
    v: 1,
    app: state.app,
    frames: state.tapeLen,
    masks: rlePairs(state.tape),
    startFrame: state.tapeFirstFrame,
  };
  // An all-center session omits the analog track entirely, keeping tapes from
  // stickless hosts (and every pre-analog golden) byte-identical.
  if (state.tapeAnalog) {
    const analog = rlePairs(state.tapeAnalog);
    if (analog.length > 1 || (analog.length === 1 && analog[0][0] !== ANALOG_CENTER)) {
      tape.analog = analog;
    }
  }
  if (state.tapeRightAnalog) {
    const right = rlePairs(state.tapeRightAnalog);
    if (right.some(([value]) => value !== ANALOG_CENTER)) tape.rightAnalog = right;
  }
  // Touch upgrades the tape to v2 only when a recorded frame actually had
  // contacts — touch-free exports stay v:1 byte-identical.
  if (state.tapeTouch) {
    const touch: [number, number[]][] = [];
    for (let i = 0; i < state.tapeLen; i++) {
      const contacts = readTouch(state.tapeTouch, (state.tapeStart + i) % TAPE_CAP);
      if (contacts) touch.push([i, contacts]);
    }
    if (touch.length > 0) {
      tape.v = 2;
      tape.touch = touch;
    }
  }
  if (state.tapeTouchSurfaces) {
    const touchSurfaces: [number, number[]][] = [];
    for (let i = 0; i < state.tapeLen; i++) {
      const surfaces = readTouch(state.tapeTouchSurfaces, (state.tapeStart + i) % TAPE_CAP);
      if (surfaces) touchSurfaces.push([i, surfaces]);
    }
    if (touchSurfaces.length > 0) {
      tape.v = 3;
      tape.touchSurfaces = touchSurfaces;
    }
  }
  if (state.tapeAxes) {
    const axes: [number, AxisDelta[]][] = [];
    for (let i = 0; i < state.tapeLen; i++) {
      const deltas = state.tapeAxes[(state.tapeStart + i) % TAPE_CAP];
      if (deltas) axes.push([i, deltas.map(value => ({ ...value }))]);
    }
    if (axes.length) { tape.v = 4; tape.axes = axes; }
  }
  if (state.tapeMotion) {
    const motion: [number, MotionState][] = [];
    for (let i = 0; i < state.tapeLen; i++) {
      const estimate = state.tapeMotion[(state.tapeFirstFrame + i) % state.tapeMotion.length];
      if (estimate) motion.push([i, __copyMotionState(estimate)]);
    }
    if (motion.length) { tape.v = 5; tape.motion = motion; }
  }
  return tape;
}

/** Expand RLE [value, run] pairs into one value per frame. */
function expandPairs(pairs: [number, number][], fill: number, total: number): Uint16Array {
  const out = new Uint16Array(total).fill(fill);
  let at = 0;
  for (const [v, n] of pairs) {
    out.fill(v, at, Math.min(at + n, total));
    at += n;
  }
  return out;
}

/** Expand a tape's RLE mask list into one mask per frame. */
export function expandTape(tape: Tape): Uint16Array {
  let total = 0;
  for (const [, n] of tape.masks) total += n;
  return expandPairs(tape.masks, 0, total);
}

/** Expand a tape's analog track (center-filled when absent). */
export function expandTapeAnalog(tape: Tape): Uint16Array {
  let total = 0;
  for (const [, n] of tape.masks) total += n;
  return expandPairs(tape.analog ?? [], ANALOG_CENTER, total);
}

/** Expand the optional right-stick lane; legacy recordings are centered. */
export function expandTapeRightAnalog(tape: Tape): Uint16Array {
  return expandPairs(tape.rightAnalog ?? [], ANALOG_CENTER, tape.masks.reduce((n, [, count]) => n + count, 0));
}

/** Expand a tape's sparse touch track into one packed-contact array (or
 *  undefined) per frame. A v1 tape yields all-undefined — no contacts. */
export function expandTapeTouch(tape: Tape): (number[] | undefined)[] {
  let total = 0;
  for (const [, n] of tape.masks) total += n;
  const out = new Array<number[] | undefined>(total).fill(undefined);
  for (const [frame, contacts] of tape.touch ?? []) {
    if (frame >= 0 && frame < total) out[frame] = contacts;
  }
  return out;
}

/** Expand the sparse relative-axis lane; old tapes contain no axis motion. */
export function expandTapeAxes(tape: Tape): (AxisDelta[] | undefined)[] {
  const total = tape.masks.reduce((n, [, count]) => n + count, 0);
  const out = new Array<AxisDelta[] | undefined>(total).fill(undefined);
  for (const [frame, deltas] of tape.axes ?? []) {
    if (Number.isInteger(frame) && frame >= 0 && frame < total) out[frame] = deltas.map(value => ({ ...value }));
  }
  return out;
}

/** Expand v5's sparse motion lane; frames without an estimate, and every
 *  earlier tape, replay with no estimate. Entries are validated copies. */
export function expandTapeMotion(tape: Tape): (MotionState | undefined)[] {
  const total = tape.masks.reduce((n, [, count]) => n + count, 0);
  const out = new Array<MotionState | undefined>(total).fill(undefined);
  for (const [frame, estimate] of tape.motion ?? []) {
    if (Number.isInteger(frame) && frame >= 0 && frame < total) out[frame] = __copyMotionState(estimate);
  }
  return out;
}

/** Expand v3's sparse surface lane; v1/v2 contacts default to primary. */
export function expandTapeTouchSurfaces(tape: Tape): (number[] | undefined)[] {
  let total = 0;
  for (const [, n] of tape.masks) total += n;
  const out = new Array<number[] | undefined>(total).fill(undefined);
  for (const [frame, surfaces] of tape.touchSurfaces ?? []) {
    if (frame >= 0 && frame < total) out[frame] = surfaces;
  }
  return out;
}

// ---------------------------------------------------------------------------
// protocol
// ---------------------------------------------------------------------------

function send(msg: unknown): void {
  try {
    state.transport?.send(JSON.stringify(msg));
  } catch {
    // never let a debug channel failure take the app down
  }
}

function pollTransport(): void {
  const t = state.transport!;
  const every = t.everyFrames ?? 1;
  if (every > 1 && state.hostCalls % every !== 0) return;
  if (!state.saidHello) {
    state.saidHello = true;
    send({ t: "hello", app: state.app, host: hostKind(), frame: state.frame });
  }
  // Drain everything pending; each chunk may batch several lines.
  for (let guard = 0; guard < 64; guard++) {
    const chunk = t.recv();
    if (!chunk) break;
    for (const line of chunk.split("\n")) {
      if (line.trim()) handleMessage(line);
    }
  }
}

function handleMessage(line: string): void {
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  const ops = state.ops;
  switch (msg.t) {
    case "inspect": {
      const id = typeof msg.id === "number" ? msg.id : 0;
      ops?.debugInspect?.(id);
      // Rect is captured by the NEXT draw; report on the following frame.
      state.inspectReportId = id || null;
      state.inspectAskedAt = state.hostCalls;
      if (!id) send({ t: "inspect", id: 0, rect: null });
      break;
    }
    case "pause":
      state.paused = true;
      state.stepQueued = 0;
      ops?.debugPause?.(true);
      sendStats();
      break;
    case "resume":
      state.paused = false;
      ops?.debugPause?.(false);
      sendStats();
      break;
    case "step":
      state.stepQueued += typeof msg.n === "number" && msg.n > 0 ? msg.n : 1;
      break;
    case "getTree":
      sendTree();
      break;
    case "eval": {
      let ok = true;
      let value: string;
      try {
        // Indirect eval: app global scope, between frames (world quiescent).
        value = fmt((0, eval)(String(msg.code)));
      } catch (e) {
        ok = false;
        value = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      }
      send({ t: "evalResult", id: msg.id, ok, value });
      break;
    }
    case "dumpTape":
      send({ t: "tape", tape: exportTape() });
      break;
    case "devStats": {
      // Device diagnostic counters + build identity (OP.debugStats). The
      // PSPLINK bridge sends this on every hello to verify the embedded
      // bundle hash against local dist/; panels can poll it for underrun/
      // presented/torn counters. Hosts without the op reply data: null so
      // the round trip still completes. (Distinct from the periodic
      // {t:"stats"} shim push — that one is JS-side frame/node/tape state.)
      let data: unknown = null;
      const raw = ops?.debugStats?.();
      if (raw) {
        try {
          data = JSON.parse(raw);
        } catch {
          data = null;
        }
      }
      send({ t: "devStats", frame: state.frame, data });
      break;
    }
    case "screenshot": {
      // PSP path only — the browser host intercepts this message itself
      // (canvas.toDataURL) and it never reaches the shim there. The native
      // side dumps raw VRAM next to the mailbox; the desktop bridge turns
      // it into the {t:"screenshot", data} PNG the panel expects.
      if (ops?.__dbgShot?.()) {
        send({ t: "screenshotRaw", file: "shot.raw", w: 480, h: 272, stride: 512, frame: state.frame });
      } else {
        send({ t: "log", level: "warn", args: ["screenshot: not supported on this host"] });
      }
      break;
    }
    case "replay": {
      // Shim-level replay: feed the tape's masks from NOW. For byte-exact
      // sessions replay from boot (the browser host intercepts this message
      // and reloads; tools/tape.ts drives fresh instances).
      const tape = msg.tape as Tape | undefined;
      if (tape && Array.isArray(tape.masks)) {
        state.replayMotion = tape.motion ? expandTapeMotion(tape) : null;
        state.replayAxes = tape.axes ? expandTapeAxes(tape) : null;
        state.replayMasks = expandTape(tape);
        state.replayAnalog = tape.analog ? expandTapeAnalog(tape) : null;
        state.replayRightAnalog = tape.rightAnalog ? expandTapeRightAnalog(tape) : null;
        state.replayTouch = tape.touch ? expandTapeTouch(tape) : null;
        state.replayTouchSurfaces = tape.touchSurfaces
          ? expandTapeTouchSurfaces(tape)
          : null;
        state.replayAt = 0;
      }
      break;
    }
    default:
      break; // unknown (e.g. host-level seek): ignore
  }
}

/** False while the transport reports that no panel is attached. */
function panelListening(): boolean {
  const listening = state.transport?.listening;
  return !listening || listening();
}

function afterFrame(): void {
  if (!panelListening()) {
    state.panelAttached = false;
    return;
  }
  if (!state.panelAttached) {
    // A panel that just attached has no tree yet, changed or not.
    state.panelAttached = true;
    state.treeDirty = true;
    state.treeSentAt = -TREE_THROTTLE;
  }
  if (state.treeDirty && state.frame - state.treeSentAt >= TREE_THROTTLE) {
    sendTree();
  }
  if (state.frame % STATS_EVERY === 0) sendStats();
}

function flushInspectReport(): void {
  const id = state.inspectReportId;
  if (id == null) return;
  const ops = state.ops;
  if (!ops?.debugRectXY || !ops.debugRectWH) {
    state.inspectReportId = null;
    return;
  }
  const xy = ops.debugRectXY();
  if (xy === -1) {
    // Not painted yet — keep waiting, but a node that never paints
    // (display:none / detached) reports null instead of hanging.
    if (state.hostCalls - state.inspectAskedAt > 60) {
      state.inspectReportId = null;
      send({ t: "inspect", id, rect: null });
    }
    return;
  }
  const wh = ops.debugRectWH();
  state.inspectReportId = null;
  send({
    t: "inspect",
    id,
    rect: [(xy << 16) >> 16, xy >> 16, wh & 0xffff, (wh >> 16) & 0xffff],
  });
}

function sendStats(): void {
  send({
    t: "stats",
    frame: state.frame,
    nodes: countMountedNodes(),
    tapeLen: state.tapeLen,
    paused: state.paused,
  });
}

function sendTree(): void {
  state.treeDirty = false;
  state.treeSentAt = state.frame;
  send({ t: "tree", frame: state.frame, root: serializeMountedTree() });
}

// ---------------------------------------------------------------------------
// tree snapshot
// ---------------------------------------------------------------------------

interface TreeNodeJson {
  i: number;
  t: string;
  /** DevTools-only grouping node; it has no native node to inspect. */
  v?: 1;
  n?: string;
  c?: string;
  x?: string;
  k?: TreeNodeJson[];
}

function isTreeMirror(value: unknown): value is NodeMirror {
  if (value == null || typeof value !== "object") return false;
  const candidate = value as Partial<NodeMirror>;
  return typeof candidate.id === "number" && typeof candidate.type === "number";
}

/**
 * Vue Vapor may place an internal fragment wrapper in a native node's
 * `children` while swapping a dynamic branch. The wrapper is not a
 * NodeMirror: it owns a possibly nested `nodes` array instead. DevTools is
 * observational and must never stop the host frame loop because of that
 * renderer-private shape, so flatten wrappers and ignore non-node metadata.
 */
function forEachTreeMirror(value: unknown, visit: (node: NodeMirror) => void): void {
  if (Array.isArray(value)) {
    for (const entry of value) forEachTreeMirror(entry, visit);
    return;
  }
  if (isTreeMirror(value)) {
    visit(value);
    return;
  }
  if (value != null && typeof value === "object") {
    const nodes = (value as { nodes?: unknown }).nodes;
    if (nodes !== undefined) forEachTreeMirror(nodes, visit);
  }
}

function forEachTreeChild(node: NodeMirror, visit: (child: NodeMirror) => void): void {
  const children = Array.isArray(node.children) ? node.children : [];
  for (const child of children) forEachTreeMirror(child, visit);
}

function serializeNode(node: NodeMirror): TreeNodeJson {
  const out: TreeNodeJson = { i: node.id, t: node === rootMirror ? "root" : node.text === undefined ? tagName(node) : "#text" };
  if (node.debugName) out.n = node.debugName;
  if (node.class) out.c = node.class;
  if (node.text) out.x = node.text.length > 80 ? node.text.slice(0, 79) + "…" : node.text;
  const kids: TreeNodeJson[] = [];
  forEachTreeChild(node, (child) => {
    if (child.anchor) return; // invisible noise
    kids.push(serializeNode(child));
  });
  if (kids.length) out.k = kids;
  return out;
}

function namedSurfaceRoot(node: NodeMirror, name: string): TreeNodeJson {
  const out = serializeNode(node);
  if (!out.n) out.n = name;
  return out;
}

function serializeMountedTree(): TreeNodeJson {
  if (!hasAuxiliarySurface()) return serializeNode(rootMirror);
  return {
    i: 0,
    t: "surfaces",
    v: 1,
    n: "Displays",
    k: [
      namedSurfaceRoot(rootMirror, "Primary display"),
      namedSurfaceRoot(getAuxiliarySurfaceRoots().native, "Auxiliary display"),
    ],
  };
}

function countNodes(node: NodeMirror): number {
  let n = 1;
  forEachTreeChild(node, (child) => {
    n += countNodes(child);
  });
  return n;
}

function countMountedNodes(): number {
  let count = countNodes(rootMirror);
  if (hasAuxiliarySurface()) count += countNodes(getAuxiliarySurfaceRoots().native);
  return count;
}

// ---------------------------------------------------------------------------
// console bridge + eval formatting
// ---------------------------------------------------------------------------

function bridgeConsole(): void {
  const g = globalThis as unknown as { console?: Record<string, (...a: unknown[]) => void> };
  // On QuickJS (Solid path) there is NO global console at all — the prelude
  // stub only ships with the Vue Vapor entry. With a transport attached the
  // channel IS the console, so create one from scratch.
  if (!g.console) g.console = {};
  const c = g.console as Record<string, (...a: unknown[]) => void> & { __pocketBridge?: { current: ConsoleBridge } };
  const bridge: ConsoleBridge = state.transport
    ? { send, listening: panelListening, log: state.transport.log }
    : { send() {}, listening: () => false };
  // A second bundle in the same realm takes over the existing mirror or
  // detaches it when no transport is present, releasing the retired shim.
  // Keep the holder callable for wrappers installed by earlier bundles.
  if (c.__pocketBridge) {
    c.__pocketBridge.current = bridge;
    return;
  }
  if (!state.transport) return;
  const holder = { current: bridge };
  c.__pocketBridge = holder;
  for (const level of ["log", "warn", "error"] as const) {
    const original = c[level];
    c[level] = (...args: unknown[]) => {
      if (holder.current.listening()) holder.current.send({ t: "log", level, args: args.map((a) => fmt(a)) });
      holder.current.log?.(level, args.map((a) => fmt(a)).join(" "));
      // On PSP the original is prelude.ts's no-op stub; elsewhere keep the
      // native console working too.
      original?.apply(c, args);
    };
  }
}

/** The shim instance that receives mirrored console lines. */
interface ConsoleBridge {
  send(msg: unknown): void;
  listening(): boolean;
  log?: (level: string, text: string) => void;
}

/** Depth/size-capped repr for eval results and console args. */
export function fmt(v: unknown, depth = 0): string {
  if (v === undefined) return "undefined";
  if (v === null) return "null";
  const t = typeof v;
  if (t === "string") {
    const s = v as string;
    return depth === 0 ? clip(s) : JSON.stringify(clip(s));
  }
  if (t === "number" || t === "boolean" || t === "bigint") return String(v);
  if (t === "function") {
    const name = (v as { name?: string }).name;
    return name ? `[function ${name}]` : "[function]";
  }
  if (depth >= 3) return Array.isArray(v) ? "[…]" : "{…}";
  if (Array.isArray(v)) {
    const items = v.slice(0, 20).map((x) => fmt(x, depth + 1));
    if (v.length > 20) items.push(`… ${v.length - 20} more`);
    return `[${items.join(", ")}]`;
  }
  if (v instanceof Error) return `${v.name}: ${v.message}`;
  const entries = Object.entries(v as Record<string, unknown>).slice(0, 20);
  const body = entries.map(([k, x]) => `${k}: ${fmt(x, depth + 1)}`).join(", ");
  return `{${body}}`;
}

function clip(s: string): string {
  return s.length > 200 ? s.slice(0, 199) + "…" : s;
}

function hostKind(): string {
  const ops = state.ops as (HostOps & { __textures?: unknown }) | null;
  // Native hosts may self-identify (pocket-ui-wgpu sets "desktop"); the
  // PSP host predates the field and falls through to the tables check.
  if (typeof ops?.__host === "string") return ops.__host;
  if (ops?.__textures !== undefined) return "psp";
  if (typeof (globalThis as { document?: unknown }).document !== "undefined") return "web";
  return "headless";
}

// ---------------------------------------------------------------------------
// manual API (globalThis.__pocketDevtools — also reachable from the REPL)
// ---------------------------------------------------------------------------

const api = {
  /** Current frame index (frames actually executed). */
  get frame(): number {
    return state.frame;
  },
  /** Export the flight recorder as a Tape (always recording, every host). */
  dumpTape: (): Tape => exportTape(),
  /** Replay a tape's masks starting now (see docs/DEVTOOLS.md on from-boot). */
  replay: (tape: Tape): void => {
    state.replayMotion = tape.motion ? expandTapeMotion(tape) : null;
    state.replayAxes = tape.axes ? expandTapeAxes(tape) : null;
    state.replayMasks = expandTape(tape);
    state.replayAnalog = tape.analog ? expandTapeAnalog(tape) : null;
    state.replayRightAnalog = tape.rightAnalog ? expandTapeRightAnalog(tape) : null;
    state.replayTouch = tape.touch ? expandTapeTouch(tape) : null;
    state.replayTouchSurfaces = tape.touchSurfaces
      ? expandTapeTouchSurfaces(tape)
      : null;
    state.replayAt = 0;
  },
};
