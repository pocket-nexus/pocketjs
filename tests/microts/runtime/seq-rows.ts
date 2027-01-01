// Rows of the groups seq and val, computed by the guest implementation of std.

import * as std from "../../../framework/src/std-microts.ts";
import { RANGE_INDICES } from "./inputs.ts";
import { absent, bool, f64, int, list, optional, str, Table } from "./row.ts";
import type { Value } from "./row.ts";

const ints = (values: readonly number[]): Value => list(values.map(int));
const ARRAYS: readonly (readonly number[])[] = [[], [1], [1, 2, 3, 4, 5], [3, 1, 3, 1]];

export function searchRows<T>(table: Table, items: readonly T[], value: T, wrap: (value: T) => Value): void {
  const args = [list(items.map(wrap)), wrap(value)] as const;
  table.add("seq.includes", ...args, bool(items.includes(value)));
  table.add("seq.indexOf", ...args, int(items.indexOf(value)));
  table.add("seq.lastIndexOf", ...args, int(items.lastIndexOf(value)));
}

function searchGrid(table: Table): void {
  for (const items of ARRAYS) for (const value of [1, 3, 9]) searchRows(table, items, value, int);
  for (const value of [NaN, -0, 0, 1.5, 2]) searchRows(table, [1.5, NaN, 0, -0, NaN, 1.5], value, f64);
  for (const value of ["a", "", "b", "\u{1f600}"]) searchRows(table, ["a", "", "\u{1f600}", "a"], value, str);
  for (const value of [undefined, 1, 2]) searchRows(table, [1, undefined, 1], value, (item) => optional(item, int));
  for (const value of [undefined, NaN, 0]) searchRows(table, [-0, undefined, NaN], value, (item) => optional(item, f64));
}

function readRows(table: Table): void {
  for (const items of ARRAYS) {
    table.add("seq.length", ints(items), int(items.length));
    for (const a of RANGE_INDICES) for (const b of RANGE_INDICES) table.add("seq.slice", ints(items), int(a), int(b), ints(items.slice(a, b)));
    for (const other of ARRAYS) table.add("seq.concat", ints(items), ints(other), ints(items.concat(other)));
    for (const separator of ["", ",", ", "]) table.add("seq.join", ints(items), str(separator), str(items.join(separator)));
  }
  for (const parts of [[], [[]], [[], [1], []], [[1, 2], [3], [4, 5, 6]], ARRAYS]) table.add("seq.flat", list(parts.map(ints)), ints(parts.flat()));
  table.add("seq.join", list([str("a"), absent, str("b")]), str("-"), str(["a", undefined, "b"].join("-")));
  table.add("seq.join", list([f64(0.1), f64(-0), f64(NaN)]), str(" "), str([0.1, -0, NaN].join(" ")));
  for (const count of [-2147483648, -1, 0, 1, 4]) table.add("seq.filled", int(count), int(7), ints(std.fill(count, 7)));
}

/** The row holds the array before, the other arguments, the value returned, and the array after. */
function mutation(table: Table, op: string, items: readonly number[], args: readonly number[], run: (target: number[]) => Value): void {
  const target = [...items];
  const result = run(target);
  table.add(op, ints(items), ...args.map(int), list([result, ints(target)]));
}

/** `splice` with inserted items. The row has the form of `mutation`, with the items as its last argument. */
export function spliceRow(table: Table, items: readonly number[], start: number, count: number, inserted: readonly number[]): void {
  const target = [...items];
  const removed = target.splice(start, count, ...inserted);
  table.add("seq.splice", ints(items), int(start), int(count), ints(inserted), list([ints(removed), ints(target)]));
}

/** The operations that change `items` in place. */
export function lengthRows(table: Table, items: readonly number[], firsts: readonly number[], seconds: readonly number[]): void {
  const nothing = (run: (target: number[]) => void) => (target: number[]): Value => {
    run(target);
    return absent;
  };
  mutation(table, "seq.push", items, [9], nothing((target) => std.push(target, 9)));
  mutation(table, "seq.pop", items, [], (target) => optional(target.pop(), int));
  mutation(table, "seq.shift", items, [], (target) => optional(target.shift(), int));
  mutation(table, "seq.unshift", items, [9], nothing((target) => target.unshift(9)));
  mutation(table, "seq.clear", items, [], nothing((target) => std.clear(target)));
  mutation(table, "seq.reverse", items, [], nothing((target) => target.reverse()));
  for (const i of firsts) {
    mutation(table, "seq.insert", items, [i, 9], nothing((target) => std.insert(target, i, 9)));
    // The guest returns undefined, or the default of the element type when the array is not empty.
    mutation(table, "seq.removeAt", items, [i], (target) => i >= 0 && i < target.length ? int(std.removeAt(target, i)) : absent);
    mutation(table, "seq.truncate", items, [i], nothing((target) => std.truncate(target, i)));
    for (const j of seconds) {
      mutation(table, "seq.removeRange", items, [i, j], (target) => ints(target.splice(i, j)));
      mutation(table, "seq.swap", items, [i, j], nothing((target) => {
        const a = target[i], b = target[j];
        if (a === undefined || b === undefined) return;
        target[i] = b;
        target[j] = a;
      }));
    }
  }
}

/** `fillRange` and both forms of `copyRange`. */
export function rangeRows(table: Table, target: readonly number[], source: readonly number[], to: number, from: number, count: number, skip: number | undefined): void {
  const filled = [...target];
  std.fillRange(filled, to, from, 99);
  table.add("seq.fillRange", ints(target), int(to), int(from), int(99), ints(filled));
  const rest: [number?] = skip === undefined ? [] : [skip];
  const args = [int(from), int(count), optional(skip, int)] as const;
  const between = [...target], within = [...target];
  std.copyRange(between, to, source, from, count, ...rest);
  std.copyRange(within, to, within, from, count, ...rest);
  table.add("seq.copyRange", ints(target), int(to), ints(source), ...args, ints(between));
  table.add("seq.copyRange:within", ints(target), int(to), ...args, ints(within));
}

interface Rect {
  readonly start: number;
  readonly stride: number;
  readonly sourceStart: number;
  readonly sourceStride: number;
  readonly width: number;
  readonly height: number;
  readonly skip: number | undefined;
}

/** `fillRect` and both forms of `copyRect`. */
export function copyRectRows(table: Table, target: readonly number[], source: readonly number[], rect: Rect): void {
  const { start, stride, sourceStart, sourceStride, width, height, skip } = rect;
  const filled = [...target];
  std.fillRect(filled, start, stride, width, height, 99);
  table.add("seq.fillRect", ints(target), int(start), int(stride), int(width), int(height), int(99), ints(filled));
  const rest: [number?] = skip === undefined ? [] : [skip];
  const args = [int(sourceStart), int(sourceStride), int(width), int(height), optional(skip, int)] as const;
  const between = [...target], within = [...target];
  std.copyRect(between, start, stride, source, sourceStart, sourceStride, width, height, ...rest);
  std.copyRect(within, start, stride, within, sourceStart, sourceStride, width, height, ...rest);
  table.add("seq.copyRect", ints(target), int(start), int(stride), ints(source), ...args, ints(between));
  table.add("seq.copyRect:within", ints(target), int(start), int(stride), ...args, ints(within));
}

function windowRows(table: Table): void {
  const target = [0, 1, 2, 3, 4, 5, 6, 7];
  const source = [10, 11, 12, 13, 14];
  const edges = [-2147483648, -2, -1, 0, 1, 3, 6, 9, 2147483647];
  for (const a of edges) for (const b of edges) {
    const after = [...target];
    std.fillRange(after, a, b, 99);
    table.add("seq.fillRange", ints(target), int(a), int(b), int(99), ints(after));
  }
  const starts = [-2147483648, -2, 0, 1, 3, 9, 2147483647];
  for (const to of starts) for (const from of starts) for (const count of [-1, 2, 4, 2147483647]) for (const skip of [undefined, 3, 12])
    rangeRows(table, target, source, to, from, count, skip);
  const grid = Array.from({ length: 16 }, (_, i) => i), tiles = Array.from({ length: 10 }, (_, i) => 10 + i);
  for (const start of [-3, 0, 5, 14]) for (const stride of [-4, 2, 4]) for (const width of [-1, 3, 5]) for (const height of [-1, 2, 4])
    for (const [sourceStart, sourceStride] of [[0, 3], [-2, 4], [9, -4]] as const) for (const skip of [undefined, 12])
      copyRectRows(table, grid, tiles, { start, stride, sourceStart, sourceStride, width, height, skip });
  // NaN differs from itself, so a NaN `skip` skips nothing.
  const floats = [1, 2, 3];
  std.copyRange(floats, 0, [NaN, 5, NaN], 0, 3, NaN);
  table.add("seq.copyRange", list([1, 2, 3].map(f64)), int(0), list([NaN, 5, NaN].map(f64)), int(0), int(3), f64(NaN), list(floats.map(f64)));
}

function equalityRows(table: Table): void {
  const row = <T>(values: readonly T[], wrap: (value: T) => Value): void => {
    for (const a of values) for (const b of values) table.add("val.equals", wrap(a), wrap(b), bool(std.equals(std.copy(a), std.copy(b))));
  };
  row([0, 1, -1], int);
  row([0, -0, NaN, 1, Infinity], f64);
  row(["", "a", "A", "\u{1f600}"], str);
  row([true, false], bool);
  row([undefined, 0, 1], (value) => optional(value, int));
  row([[], [1], [1, 2], [2, 1]], ints);
  row([[], [NaN], [0], [-0]], (value) => list(value.map(f64)));
  row([[undefined], [1], [], [undefined, 1]], (value) => list(value.map((item) => optional(item, int))));
  row([[[1], []], [[1]], [[], [1]]], (value) => list(value.map(ints)));
}

export function seqTable(): Table {
  const table = new Table();
  searchGrid(table);
  readRows(table);
  for (const items of ARRAYS) lengthRows(table, items, RANGE_INDICES, RANGE_INDICES);
  for (const items of ARRAYS) for (const start of RANGE_INDICES) for (const count of RANGE_INDICES) for (const inserted of [[], [7], [7, 8, 9]])
    spliceRow(table, items, start, count, inserted);
  windowRows(table);
  equalityRows(table);
  return table;
}
