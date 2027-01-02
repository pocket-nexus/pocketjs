// seq.*: arrays and capacity buffers. An index outside the array is ignored by a write
// and gives an absent value on removal.

import { bug } from "../../support/assert.ts";
import { MOST_ELEMENTS } from "../interp-steps.ts";
import { trap } from "../interp-trap.ts";
import { expectIndex, expectItems, expectText, expectValue, isTagged, optional, sameValueZero, seq, UNIT, type Value, valuesEqual } from "../interp-value.ts";
import { assertCapacity, assertFits } from "./capacity.ts";
import { joinText } from "./display.ts";
import { arg, argType, pure, type RtImpl, type RtUse, update } from "./op.ts";
import { copyRange, copyRect, fillRange, fillRect, type Skip } from "./seq-window.ts";

const items = (args: readonly Value[], index: number): readonly Value[] => expectItems(arg(args, index));
const int = (args: readonly Value[], index: number): number => expectIndex(arg(args, index));

const toInt = (run: (args: readonly Value[], use: RtUse) => number): RtImpl => pure((args, use) => use.types.int(run(args, use), use.ty));
const toItems = (run: (args: readonly Value[], use: RtUse) => readonly Value[]): RtImpl => pure((args, use) => seq(run(args, use)));

/** An operation on a copy of the changed array; `run` returns the result of the operation. */
const change = (run: (target: Value[], args: readonly Value[], use: RtUse) => Value): RtImpl =>
  update((target, args, use) => {
    const copy = [...expectItems(target)];
    const result = run(copy, args, use);
    const value = seq(copy);
    assertCapacity(use, value);
    return { value, result };
  });

/** An operation without a result. */
const write = (run: (target: Value[], args: readonly Value[], use: RtUse) => void): RtImpl =>
  change((target, args, use) => {
    run(target, args, use);
    return UNIT;
  });

function filled(count: number, value: Value): readonly Value[] {
  if (count > MOST_ELEMENTS) return trap("runtime", `an array of ${count} elements does not fit in memory`);
  return Array.from({ length: Math.max(0, count) }, () => value);
}

/**
 * An element that may be missing, as the type `option(elem)`. That type is `elem` itself
 * when the elements are options or units; a missing one is then the absent element.
 */
function removed(value: Value | undefined, use: RtUse): Value {
  return use.ty === use.types.elementOf(argType(use, 0)) ? (value ?? use.types.defaultOf(use.ty)) : optional(value);
}

function removeAt(target: Value[], index: number): Value | undefined {
  return index >= 0 && index < target.length ? target.splice(index, 1)[0] : undefined;
}

function swap(target: Value[], a: number, b: number): void {
  const [x, y] = [target[a], target[b]];
  if (x === undefined || y === undefined) return;
  target[a] = y;
  target[b] = x;
}

/**
 * The value that a copy leaves out, or null. The operand has the type `option(elem)`,
 * which is `elem` itself when the elements are options or units: an absent operand then
 * means that nothing is left out.
 */
function skipOf(args: readonly Value[], index: number, use: RtUse): Skip {
  const given = arg(args, index);
  if (isTagged(given, "none") || isTagged(given, "unit")) return null;
  const { value } = expectValue(given, "some");
  // `args` is without the changed operand, so the type is one position further on.
  return argType(use, index + 1) === use.types.elementOf(argType(use, 0)) ? given : value;
}

export const SEQ = {
  "seq.length": toInt((args) => items(args, 0).length),
  "seq.withCapacity": toItems(() => []),
  "seq.filled": toItems((args) => filled(int(args, 0), arg(args, 1))),
  "seq.includes": pure((args) => items(args, 0).some((item) => sameValueZero(item, arg(args, 1)))),
  "seq.indexOf": toInt((args) => items(args, 0).findIndex((item) => valuesEqual(item, arg(args, 1)))),
  "seq.lastIndexOf": toInt((args) => items(args, 0).findLastIndex((item) => valuesEqual(item, arg(args, 1)))),
  "seq.slice": toItems((args) => items(args, 0).slice(int(args, 1), int(args, 2))),
  "seq.concat": toItems((args) => [...items(args, 0), ...items(args, 1)]),
  "seq.join": pure((args, use) => {
    const elem = use.types.elementOf(argType(use, 0));
    return joinText(arg(args, 0), () => elem, expectText(arg(args, 1)), use.types);
  }),
  "seq.flat": toItems((args) => items(args, 0).flatMap((inner) => expectItems(inner))),
  "seq.push": write((target, args) => void target.push(arg(args, 0))),
  "seq.pop": change((target, _args, use) => removed(target.pop(), use)),
  "seq.shift": change((target, _args, use) => removed(target.shift(), use)),
  "seq.unshift": write((target, args) => void target.unshift(arg(args, 0))),
  "seq.insert": write((target, args) => void target.splice(Math.max(0, int(args, 0)), 0, arg(args, 1))),
  "seq.removeAt": change((target, args, use) => removed(removeAt(target, int(args, 0)), use)),
  "seq.removeRange": change((target, args) => seq(target.splice(int(args, 0), int(args, 1)))),
  "seq.splice": change((target, args) => seq(target.splice(int(args, 0), int(args, 1), ...items(args, 2)))),
  "seq.clear": write((target) => void (target.length = 0)),
  "seq.truncate": write((target, args) => void (target.length = Math.min(target.length, Math.max(0, int(args, 0))))),
  "seq.reverse": write((target) => void target.reverse()),
  "seq.swap": write((target, args) => swap(target, int(args, 0), int(args, 1))),
  "seq.fillRange": write((target, args) => fillRange(target, int(args, 0), int(args, 1), arg(args, 2))),
  "seq.copyRange": write((target, args, use) =>
    copyRange(target, int(args, 0), { items: items(args, 1), start: int(args, 2) }, int(args, 3), skipOf(args, 4, use)),
  ),
  "seq.fillRect": write((target, args) =>
    fillRect(target, { start: int(args, 0), stride: int(args, 1) }, { width: int(args, 2), height: int(args, 3) }, arg(args, 4)),
  ),
  "seq.copyRect": write((target, args, use) =>
    copyRect(
      target,
      { start: int(args, 0), stride: int(args, 1) },
      { items: items(args, 2), start: int(args, 3), stride: int(args, 4) },
      { width: int(args, 5), height: int(args, 6) },
      skipOf(args, 7, use),
    ),
  ),
  "seq.copyRangeWithin": write((target, args, use) =>
    copyRange(target, int(args, 0), { items: [...target], start: int(args, 1) }, int(args, 2), skipOf(args, 3, use)),
  ),
  "seq.copyRectWithin": write((target, args, use) =>
    copyRect(
      target,
      { start: int(args, 0), stride: int(args, 1) },
      { items: [...target], start: int(args, 2), stride: int(args, 3) },
      { width: int(args, 4), height: int(args, 5) },
      skipOf(args, 6, use),
    ),
  ),
  "seq.toCap": pure((args, use) => {
    assertFits(use, use.ty, arg(args, 0));
    return arg(args, 0);
  }),
  "seq.fromCap": pure((args) => arg(args, 0)),
  "seq.capacity": toInt((_args, use) => use.types.capacityOf(argType(use, 0)) ?? bug("the capacity of a value without one")),
} as const;
