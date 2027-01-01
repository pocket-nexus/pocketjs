// How values move through an intrinsic: from its arguments to its result, into the array it
// writes, and to and from its callback.

import { unreachable } from "../support/assert.ts";
import type { IntrinsicId } from "../hir/intrinsics.ts";
import type { Slots, Typed } from "./closures-slots.ts";

/** The locations a callback reads its arguments from and gives its result to. */
export interface CallbackSlots {
  readonly params: readonly Typed[];
  readonly result: Typed;
}

/**
 * Applies the flows of one intrinsic. `args` are the locations of the arguments; at a
 * callback position `callback` holds the locations of the function instead.
 */
export function intrinsicFlows(slots: Slots, op: IntrinsicId, args: readonly Typed[], result: Typed, callback: CallbackSlots | null): void {
  const isArray = ({ ty }: Typed): boolean => slots.types.elementType(ty) !== undefined;
  const flow = (from: Typed | undefined, to: Typed | undefined): void => {
    if (from !== undefined && to !== undefined) slots.flow(from, to);
  };
  const elem = (at: Typed | undefined): Typed | undefined => (at !== undefined && isArray(at) ? slots.inner(at) : undefined);
  const [array, second, third] = args;
  const element = elem(array);

  /** `(element, index, array) => …` */
  const eachElement = (): void => {
    flow(element, callback?.params[0]);
    flow(array, callback?.params[2]);
  };
  switch (op) {
    case "arr.at":
    case "arr.pop":
    case "arr.shift":
    case "arr.removeAt":
      return flow(element, result);
    case "arr.slice":
    case "arr.toReversed":
    case "arr.removeRange":
      return flow(element, elem(result));
    case "arr.concat":
      flow(element, elem(result));
      return flow(elem(second), elem(result));
    case "arr.with":
      flow(element, elem(result));
      return flow(third, elem(result));
    case "arr.flat":
      return flow(elem(element), elem(result));
    case "arr.filled":
    case "arr.filledShared":
      return flow(second, elem(result));
    case "arr.splice":
      flow(element, elem(result));
      return flow(elem(args[3]), element);

    case "arr.push":
    case "arr.unshift":
      return flow(second, element);
    case "arr.insert":
      return flow(third, element);
    case "arr.fillRange":
    case "arr.fillRangeShared":
      return flow(args[3], element);
    case "arr.fillRect":
      return flow(args[5], element);
    case "arr.copyRange":
      flow(elem(third), element);
      // The value a copy leaves out.
      return flow(args[5], element);
    case "arr.copyRect":
      flow(elem(args[3]), element);
      return flow(args[8], element);

    case "arr.map":
      eachElement();
      return flow(callback?.result, elem(result));
    case "arr.flatMap":
      eachElement();
      return flow(elem(callback?.result), elem(result));
    case "arr.filter":
      eachElement();
      return flow(element, elem(result));
    case "arr.find":
    case "arr.findLast":
      eachElement();
      return flow(element, result);
    case "arr.findIndex":
    case "arr.findLastIndex":
    case "arr.some":
    case "arr.every":
    case "arr.forEach":
      return eachElement();
    case "arr.reduce":
    case "arr.reduceRight":
      // `(accumulator, element, index, array) => accumulator`
      flow(third, result);
      flow(result, callback?.params[0]);
      flow(element, callback?.params[1]);
      flow(array, callback?.params[3]);
      return flow(callback?.result, result);
    case "arr.generate":
      return flow(callback?.result, elem(result));
    case "arr.toSorted":
    case "arr.sort":
      flow(element, callback?.params[0]);
      flow(element, callback?.params[1]);
      return op === "arr.toSorted" ? flow(element, elem(result)) : undefined;

    case "val.copy":
      return flow(array, result);

    case "num.cast":
    case "num.truncToInt":
    case "num.floorToInt":
    case "num.ceilToInt":
    case "num.roundToInt":
    case "num.idiv":
    case "num.imod":
    case "num.min":
    case "num.max":
    case "num.abs":
    case "num.clamp":
    case "num.sign":
    case "num.isNaN":
    case "num.isFinite":
    case "num.isInteger":
    case "num.toFixed":
    case "num.parseInt":
    case "num.parseFloat":
    case "num.fromString":
    case "num.toStringRadix":
    case "math.floor":
    case "math.ceil":
    case "math.round":
    case "math.trunc":
    case "math.sqrt":
    case "math.cbrt":
    case "math.sin":
    case "math.cos":
    case "math.tan":
    case "math.asin":
    case "math.acos":
    case "math.atan":
    case "math.atan2":
    case "math.exp":
    case "math.log":
    case "math.log2":
    case "math.log10":
    case "math.pow":
    case "math.hypot":
    case "math.imul":
    case "str.codePointCount":
    case "str.length":
    case "str.at":
    case "str.charAt":
    case "str.charCodeAt":
    case "str.codePointAt":
    case "str.slice":
    case "str.substring":
    case "str.indexOf":
    case "str.lastIndexOf":
    case "str.includes":
    case "str.startsWith":
    case "str.endsWith":
    case "str.toUpperCase":
    case "str.toLowerCase":
    case "str.trim":
    case "str.trimStart":
    case "str.trimEnd":
    case "str.padStart":
    case "str.padEnd":
    case "str.repeat":
    case "str.split":
    case "str.replace":
    case "str.replaceAll":
    case "str.codePoints":
    case "str.fromCodePoint":
    case "str.fromCharCode":
    case "str.chars":
    case "arr.length":
    case "arr.includes":
    case "arr.indexOf":
    case "arr.lastIndexOf":
    case "arr.join":
    case "arr.clear":
    case "arr.truncate":
    case "arr.reverse":
    case "val.equals":
    case "val.capacity":
    case "val.embedBytes":
    case "host.log":
    case "host.random":
    case "host.now":
      // The result is a scalar or a string, or the elements stay where they are.
      return;
    default:
      return unreachable(op, "intrinsic");
  }
}
