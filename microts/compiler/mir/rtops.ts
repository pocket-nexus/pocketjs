/**
 * Runtime operations: the operations of MIR that are implemented by the runtime crate
 * (`engine/microts-runtime`) or expanded inline by the backend.
 *
 * One entry per operation. The entry says how each operand is passed, which
 * capabilities the operation uses, whether it has effects, and in which phases it may
 * appear. The result type is on the MIR node; the verifier checks it against the rule
 * registered for the operation in `mir/verify.ts`.
 *
 * Operations are grouped by the module of the runtime crate that implements them. A
 * lowering pass that introduces an operation adds its entry here.
 *
 * Before the phase "owned" the argument for a "mut" operand is a `read` of a place and
 * denotes the place. A cell passed that way notifies once, after the operation.
 */

import type { CapMode, MirPhase } from "./nodes.ts";

/** How an operand of a runtime operation is passed. */
export type RtParamMode =
  /** A bitwise copyable value. */
  | "copy"
  /** Read through a shared reference. */
  | "ref"
  /** Written through an exclusive reference; the operand is a place. */
  | "mut"
  /** The operation takes ownership. */
  | "own";

export type RtCap = "ui" | "sched" | "host" | "unit";

export interface RtOpInfo {
  /** One mode per operand; `rest` is the mode of every operand past the listed ones. */
  readonly params: readonly RtParamMode[];
  readonly rest: RtParamMode | null;
  /**
   * Capabilities the operation uses. "unit" is the storage of the unit named by the
   * first `unit` static, or of the unit that holds the cell named by the first `cell` static.
   */
  readonly caps: readonly { readonly cap: RtCap; readonly mode: CapMode }[];
  /** No effect besides the result: the operation can be removed when the result is unused. */
  readonly pure: boolean;
  /** The first and last phase in which the operation may appear. */
  readonly from: MirPhase;
  readonly until: MirPhase;
}

type Caps = RtOpInfo["caps"];

const NO_CAPS: Caps = [];

function pure(...params: RtParamMode[]): RtOpInfo {
  return { params, rest: null, caps: NO_CAPS, pure: true, from: "built", until: "owned" };
}

function effect(params: readonly RtParamMode[], caps: Caps = NO_CAPS): RtOpInfo {
  return { params, rest: null, caps, pure: false, from: "built", until: "owned" };
}

/**
 * An operation without a side effect that stops the program for some operands: a radix
 * outside 2 to 36, a negative count, a value larger than a capacity, a result larger than the memory. It is
 * not pure, because the stop is observable.
 */
function trapping(...params: RtParamMode[]): RtOpInfo {
  return effect(params);
}

export const RT_OPS = {
  // --- num: scalar arithmetic that is not a plain operator ---------------------------
  "num.truncToInt": pure("copy"),
  "num.floorToInt": pure("copy"),
  "num.ceilToInt": pure("copy"),
  "num.roundToInt": pure("copy"),
  "num.idiv": pure("copy", "copy"),
  "num.imod": pure("copy", "copy"),
  "num.min": pure("copy", "copy"),
  "num.max": pure("copy", "copy"),
  "num.abs": pure("copy"),
  "num.clamp": pure("copy", "copy", "copy"),
  "num.sign": pure("copy"),
  "num.isNaN": pure("copy"),
  "num.isFinite": pure("copy"),
  "num.isInteger": pure("copy"),
  "num.parseInt": pure("ref", "copy"),
  "num.parseFloat": pure("ref"),
  /** `Number(text)`: the whole text is a numeric literal; the empty string is 0, anything else is NaN. */
  "num.fromString": pure("ref"),
  "math.floor": pure("copy"),
  "math.ceil": pure("copy"),
  "math.round": pure("copy"),
  "math.trunc": pure("copy"),
  "math.sqrt": pure("copy"),
  "math.cbrt": pure("copy"),
  "math.sin": pure("copy"),
  "math.cos": pure("copy"),
  "math.tan": pure("copy"),
  "math.asin": pure("copy"),
  "math.acos": pure("copy"),
  "math.atan": pure("copy"),
  "math.atan2": pure("copy", "copy"),
  "math.exp": pure("copy"),
  "math.log": pure("copy"),
  "math.log2": pure("copy"),
  "math.log10": pure("copy"),
  "math.pow": pure("copy", "copy"),
  "math.hypot": pure("copy", "copy"),

  // --- text: strings and formatting --------------------------------------------------
  /** A new string from the formatted operands; each operand has a displayable type. */
  "text.format": { params: [], rest: "ref", caps: NO_CAPS, pure: true, from: "built", until: "owned" },
  /** Appends the formatted operands to the string place in operand 0. */
  "text.append": { params: ["mut"], rest: "ref", caps: NO_CAPS, pure: false, from: "built", until: "owned" },
  /** The count of digits is from 0 to 100. */
  "text.toFixed": trapping("copy", "copy"),
  /** The digits of an integer in a radix from 2 to 36. */
  "text.fromIntRadix": trapping("copy", "copy"),
  "text.eq": pure("ref", "ref"),
  /** Three-way comparison in UTF-16 code unit order: negative, zero or positive. */
  "text.compare": pure("ref", "ref"),
  "text.codePointCount": pure("ref"),
  "text.length": pure("ref"),
  "text.at": pure("ref", "copy"),
  "text.charAt": pure("ref", "copy"),
  /** The index is inside the text: the result is an integer and has no value for another one. */
  "text.charCodeAt": trapping("ref", "copy"),
  "text.codePointAt": pure("ref", "copy"),
  "text.slice": pure("ref", "copy", "copy"),
  "text.substring": pure("ref", "copy", "copy"),
  "text.indexOf": pure("ref", "ref", "copy"),
  "text.lastIndexOf": pure("ref", "ref", "copy"),
  "text.includes": pure("ref", "ref", "copy"),
  "text.startsWith": pure("ref", "ref", "copy"),
  "text.endsWith": pure("ref", "ref", "copy"),
  "text.toUpperCase": pure("ref"),
  "text.toLowerCase": pure("ref"),
  "text.trim": pure("ref"),
  "text.trimStart": pure("ref"),
  "text.trimEnd": pure("ref"),
  "text.padStart": trapping("ref", "copy", "ref"),
  "text.padEnd": trapping("ref", "copy", "ref"),
  "text.repeat": trapping("ref", "copy"),
  "text.split": pure("ref", "ref"),
  "text.replace": pure("ref", "ref", "ref"),
  "text.replaceAll": pure("ref", "ref", "ref"),
  "text.codePoints": pure("ref"),
  /** An array with one string per code point. */
  "text.chars": pure("ref"),
  "text.fromCodePoint": pure("copy"),
  "text.fromCharCode": pure("copy"),
  /**
   * A string as a value of a type `cap(str, n)`; a longer one stops a development build and
   * is cut in a release build. The other direction is `text.format` of the one operand.
   */
  "text.toCap": trapping("ref"),
  /** The static name of an enum variant. */
  "text.enumName": pure("copy"),

  // --- seq: arrays and capacity buffers ----------------------------------------------
  "seq.length": pure("ref"),
  /** A new empty array with room for the given number of elements. */
  "seq.withCapacity": pure("copy"),
  "seq.filled": trapping("copy", "ref"),
  "seq.includes": pure("ref", "ref"),
  "seq.indexOf": pure("ref", "ref"),
  "seq.lastIndexOf": pure("ref", "ref"),
  "seq.slice": pure("ref", "copy", "copy"),
  "seq.concat": pure("ref", "ref"),
  "seq.join": pure("ref", "ref"),
  /** The elements of the arrays of an array, in order. */
  "seq.flat": pure("ref"),
  "seq.push": effect(["mut", "own"]),
  /** Removes and returns the last element as an option. */
  "seq.pop": effect(["mut"]),
  "seq.shift": effect(["mut"]),
  "seq.unshift": effect(["mut", "own"]),
  "seq.insert": effect(["mut", "copy", "own"]),
  /** Removes and returns the element at an index as an option. */
  "seq.removeAt": effect(["mut", "copy"]),
  "seq.removeRange": effect(["mut", "copy", "copy"]),
  /** Removes the range `(start, count)`, inserts the elements of operand 3 there and returns the removed elements. */
  "seq.splice": effect(["mut", "copy", "copy", "own"]),
  "seq.clear": effect(["mut"]),
  "seq.truncate": effect(["mut", "copy"]),
  "seq.reverse": effect(["mut"]),
  "seq.swap": effect(["mut", "copy", "copy"]),
  "seq.fillRange": effect(["mut", "copy", "copy", "ref"]),
  "seq.copyRange": effect(["mut", "copy", "ref", "copy", "copy", "ref"]),
  "seq.fillRect": effect(["mut", "copy", "copy", "copy", "copy", "ref"]),
  "seq.copyRect": effect(["mut", "copy", "copy", "ref", "copy", "copy", "copy", "copy", "ref"]),
  /**
   * `copyRange` and `copyRect` where the source is the target: the operands are those of the
   * operation between two arrays without the source. The elements written are those the
   * array held before the operation.
   */
  "seq.copyRangeWithin": effect(["mut", "copy", "copy", "copy", "ref"]),
  "seq.copyRectWithin": effect(["mut", "copy", "copy", "copy", "copy", "copy", "copy", "ref"]),
  /**
   * An array as a value of a type `cap(array(elem), n)`; a longer one stops a development
   * build and is cut in a release build.
   */
  "seq.toCap": trapping("own"),
  /** The elements of a capacity buffer as a plain array. */
  "seq.fromCap": pure("own"),
  /** The declared capacity of a capacity buffer. */
  "seq.capacity": pure("ref"),

  // --- val: whole values -------------------------------------------------------------
  /** Structural equality of two values of one type. */
  "val.equals": pure("ref", "ref"),
  /** The default value of a type: zero, false, the empty string or array, the first enum variant. */
  "val.default": pure(),

  // --- cell: reactive storage --------------------------------------------------------
  /**
   * Statics: the cell. Operand: the `unitref` of the instance that holds it. Marks the
   * reactions that depend on the cell; none runs before the batch ends.
   */
  "cell.notify": effect(["copy"], [{ cap: "sched", mode: "exclusive" }, { cap: "unit", mode: "exclusive" }]),
  /** Statics: the cell. Operand: the `unitref`. Records the cell as a dependency of the running reaction, when there is one. */
  "cell.track": effect(["copy"], [{ cap: "sched", mode: "exclusive" }, { cap: "unit", mode: "exclusive" }]),

  // --- unit: unit instances ----------------------------------------------------------
  /** A `unitref` as an `instance`. */
  "unit.erase": pure("copy"),
  /** Statics: the unit. An `instance` as the `unitref` of that unit; the instance is one of that unit. */
  "unit.cast": pure("copy"),

  // --- host --------------------------------------------------------------------------
  /** Emits a log command with the formatted operands. */
  "host.log": { params: [], rest: "ref", caps: [{ cap: "host", mode: "exclusive" }], pure: false, from: "built", until: "owned" },
  /** A float in [0, 1) from the host's random source. */
  "host.random": effect([], [{ cap: "host", mode: "exclusive" }]),
  /** The model clock in milliseconds. */
  "host.now": { params: [], rest: null, caps: [{ cap: "host", mode: "shared" }], pure: true, from: "built", until: "owned" },
} as const satisfies Record<string, RtOpInfo>;

export type RtOp = keyof typeof RT_OPS;

export function rtOpInfo(op: RtOp): RtOpInfo {
  return RT_OPS[op];
}

export function isRtOp(name: string): name is RtOp {
  return Object.hasOwn(RT_OPS, name);
}

/** The mode of operand `index` of an operation; null when the operation takes no such operand. */
export function rtParamMode(op: RtOp, index: number): RtParamMode | null {
  const info: RtOpInfo = RT_OPS[op];
  return info.params[index] ?? info.rest;
}
