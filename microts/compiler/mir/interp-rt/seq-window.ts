// Writes to ranges and rectangles of an array. A range outside the array is clipped. The
// rows of a rectangle are clipped one by one, in row order.

import { type Value, valuesEqual } from "../interp-value.ts";

/** The value that is not copied; null copies every value. NaN differs from itself, so it is always copied. */
export type Skip = Value | null;

interface Rows {
  readonly start: number;
  /** The distance between the starts of two rows. */
  readonly stride: number;
}

interface Size {
  readonly width: number;
  readonly height: number;
}

interface Source {
  readonly items: readonly Value[];
  readonly start: number;
}

/** A negative bound is 0. */
export function fillRange(target: Value[], start: number, end: number, value: Value): void {
  target.fill(value, Math.max(0, start), Math.max(0, end));
}

export function fillRect(target: Value[], { start, stride }: Rows, { width, height }: Size, value: Value): void {
  for (let row = 0; row < height; row++) {
    const first = start + row * stride;
    fillRange(target, first, first + width, value);
  }
}

/** An element is copied where both positions are inside their arrays. */
export function copyRange(target: Value[], start: number, source: Source, count: number, skip: Skip): void {
  const first = Math.max(0, -start, -source.start);
  const end = Math.min(count, target.length - start, source.items.length - source.start);
  for (let offset = first; offset < end; offset++) {
    const value = source.items[source.start + offset];
    if (value !== undefined && (skip === null || !valuesEqual(value, skip))) target[start + offset] = value;
  }
}

export function copyRect(target: Value[], to: Rows, source: Source & Rows, { width, height }: Size, skip: Skip): void {
  for (let row = 0; row < height; row++) {
    copyRange(target, to.start + row * to.stride, { items: source.items, start: source.start + row * source.stride }, width, skip);
  }
}
