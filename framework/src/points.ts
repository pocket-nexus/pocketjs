// Many small marks on one node: particles, a starfield, a dot sphere, a
// waveform.
//
// A mark is a cell of a coverage atlas at a position relative to its node, and
// a node draws all of its marks as one native glyph run in its text color. A
// frame writes one buffer and makes one host call, whatever the number of
// marks; a node per mark costs a property write and a draw op each.
//
//   const atlas = loadPointAtlas(63, 8, 8, coverage);
//   const words = new Int32Array(200 * 2);
//   <Points atlas={atlas} ref={(node) => (field = node)} class="text-white" />
//   onFrame(() => {
//     for (let i = 0; i < 200; i++) {
//       words[i * 2] = (x & 0xffff) | (y << 16); // the cell's top-left corner
//       words[i * 2 + 1] = cell;
//     }
//     setPoints(field, atlas, words);
//   });
//
// Cells stay upright and keep their size: a transform on the node or above it
// moves their positions. Points may lie outside the node's box; overflow-hidden
// on the node clips them to it. A cell that begins left of or above the screen
// is not drawn, as with baked text. Points take no pointer hits, and a subtree
// under a perspective root does not draw them.

import type { JSX as SolidJSX } from "solid-js";
import { createRenderEffect, splitProps } from "solid-js";
import {
  FONT_CMAP_ENTRY_SIZE,
  FONT_HEADER_SIZE,
  FONT_MAGIC,
  FONT_VERSION,
  MAX_FONT_SLOTS,
} from "../../contracts/spec/spec.ts";
import { getOps } from "./host.ts";
import type { NodeMirror } from "./native-tree.ts";
import { View, type ViewProps } from "./primitives.ts";

/** Mirrors app-config.ts APP_FONT_SLOT_FIRST, which would bring the config schema into the bundle. */
const APP_FONT_SLOT_FIRST = 24;

/** The cells `setPoints` draws from. */
export interface PointAtlas {
  /** The font slot that holds the cells. */
  readonly slot: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  /** Cells are numbered 0..count - 1. */
  readonly count: number;
}

/**
 * Load `coverage` as an atlas: cells one after another, each `cellWidth` x
 * `cellHeight` alpha bytes, top row first. A mark's brightness and size are
 * the cell it uses, so bake one cell per step.
 *
 * `slot` is a font slot the app does not use for text, 24..63; loading a slot
 * again replaces its cells.
 */
export function loadPointAtlas(
  slot: number,
  cellWidth: number,
  cellHeight: number,
  coverage: Uint8Array,
): PointAtlas {
  if (!Number.isInteger(slot) || slot < APP_FONT_SLOT_FIRST || slot >= MAX_FONT_SLOTS) {
    throw new RangeError(`point atlas slot ${slot} is outside ${APP_FONT_SLOT_FIRST}..${MAX_FONT_SLOTS - 1}`);
  }
  for (const size of [cellWidth, cellHeight]) {
    if (!Number.isInteger(size) || size < 1 || size > 255) {
      throw new RangeError(`point atlas cell is ${cellWidth}x${cellHeight}; each side is 1..255`);
    }
  }
  const count = coverage.length / (cellWidth * cellHeight);
  if (!Number.isInteger(count) || count < 1 || count > 0xffff) {
    throw new RangeError(`${coverage.length} coverage bytes are not 1..65535 cells of ${cellWidth}x${cellHeight}`);
  }
  const cells = FONT_HEADER_SIZE + count * FONT_CMAP_ENTRY_SIZE;
  const blob = new Uint8Array(cells + coverage.length);
  const view = new DataView(blob.buffer);
  view.setUint32(0, FONT_MAGIC, true);
  view.setUint16(4, FONT_VERSION, true);
  view.setUint16(6, count, true);
  // Cell size, baseline and line height, slot, flags, density, em size.
  blob.set([cellWidth, cellHeight, cellHeight, cellHeight, slot, 0, 1, cellHeight], 8);
  for (let cell = 0; cell < count; cell++) {
    // Private-use characters: nothing a text could ask this slot for.
    const entry = FONT_HEADER_SIZE + cell * FONT_CMAP_ENTRY_SIZE;
    view.setUint32(entry, 0xf0000 + cell, true);
    view.setUint16(entry + 4, cell, true);
    blob[entry + 6] = cellWidth;
  }
  blob.set(coverage, cells);
  getOps().loadFontAtlas?.(blob);
  return { slot, cellWidth, cellHeight, count };
}

/**
 * Draw the first `count` points of `words` on `node`, in place of the points
 * it had; 0 removes them. Two words per point: the position of the cell's
 * top-left corner in whole pixels from the node's, `(x & 0xffff) | (y << 16)`,
 * then the cell number. The host copies the words, so one buffer serves every
 * frame.
 */
export function setPoints(
  node: NodeMirror | undefined,
  atlas: PointAtlas,
  words: Int32Array,
  count: number = words.length >> 1,
): void {
  if (!node) return;
  getOps().setPoints?.(node.id, atlas.slot, new Uint8Array(words.buffer, words.byteOffset, count * 8));
}

export interface PointsProps extends ViewProps {
  atlas: PointAtlas;
  /** Points to draw when they change as a whole; a frame loop calls `setPoints` on the node instead. */
  points?: Int32Array;
}

/** A view that draws points above its background and below its children. */
export function Points(props: PointsProps): SolidJSX.Element {
  const [own, view] = splitProps(props, ["atlas", "points"]);
  const node = View(view);
  createRenderEffect(() => {
    if (own.points) setPoints(node as unknown as NodeMirror, own.atlas, own.points);
  });
  return node;
}
