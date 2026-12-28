// framework/src/points.ts: the atlas blob the core parses, and the records one
// setPoints call hands the host.
import { beforeEach, expect, test } from "bun:test";
import { APP_FONT_SLOT_FIRST } from "../contracts/spec/app-config.ts";
import { FONT_CMAP_ENTRY_SIZE, FONT_HEADER_SIZE, FONT_MAGIC, FONT_VERSION } from "../contracts/spec/spec.ts";
import { installHost, type HostOps } from "../framework/src/host.ts";
import { createElement, resetRendererState } from "../framework/src/native-tree.ts";
import { loadPointAtlas, setPoints } from "../framework/src/points.ts";

let atlases: Uint8Array[], calls: [number, number, number[]][];

function install(points = true): void {
  atlases = [];
  calls = [];
  let nextId = 100;
  const ops = {
    createNode: () => nextId++,
    loadFontAtlas: (blob: Uint8Array) => void atlases.push(blob),
    ...(points && {
      setPoints: (id: number, atlas: number, records: Uint8Array) => {
        // The core reads the view, not its buffer.
        const view = new DataView(records.buffer, records.byteOffset, records.byteLength);
        const fields: number[] = [];
        for (let at = 0; at < records.byteLength; at += 8) {
          fields.push(view.getInt16(at, true), view.getInt16(at + 2, true), view.getUint16(at + 4, true), view.getUint16(at + 6, true));
        }
        calls.push([id, atlas, fields]);
      },
    }),
  } as unknown as HostOps;
  installHost({ kind: "injected", target: "test", strict: true, ops });
  resetRendererState();
}

beforeEach(() => install());

test("loadPointAtlas writes a font atlas of its cells", () => {
  const coverage = Uint8Array.from({ length: 3 * 4 * 2 }, (_, i) => i * 10);
  const atlas = loadPointAtlas(40, 4, 2, coverage);
  expect(atlas).toEqual({ slot: 40, cellWidth: 4, cellHeight: 2, count: 3 });
  const blob = atlases[0]!, view = new DataView(blob.buffer);
  expect(view.getUint32(0, true)).toBe(FONT_MAGIC);
  expect(view.getUint16(4, true)).toBe(FONT_VERSION);
  expect(view.getUint16(6, true)).toBe(3);
  expect([...blob.subarray(8, 16)]).toEqual([4, 2, 2, 2, 40, 0, 1, 2]);
  for (let cell = 0; cell < 3; cell++) {
    const entry = FONT_HEADER_SIZE + cell * FONT_CMAP_ENTRY_SIZE;
    expect(view.getUint32(entry, true)).toBe(0xf0000 + cell);
    expect(view.getUint16(entry + 4, true)).toBe(cell);
  }
  expect([...blob.subarray(FONT_HEADER_SIZE + 3 * FONT_CMAP_ENTRY_SIZE)]).toEqual([...coverage]);
});

test("loadPointAtlas refuses text slots and partial cells", () => {
  const cell = new Uint8Array(64);
  expect(() => loadPointAtlas(APP_FONT_SLOT_FIRST - 1, 8, 8, cell)).toThrow(RangeError);
  expect(() => loadPointAtlas(64, 8, 8, cell)).toThrow(RangeError);
  expect(() => loadPointAtlas(40, 0, 8, cell)).toThrow(RangeError);
  expect(() => loadPointAtlas(40, 8, 8, new Uint8Array(65))).toThrow(RangeError);
  expect(() => loadPointAtlas(40, 8, 8, new Uint8Array(0))).toThrow(RangeError);
  expect(atlases).toEqual([]);
  expect(loadPointAtlas(APP_FONT_SLOT_FIRST, 8, 8, cell).count).toBe(1);
});

test("setPoints hands over the first count points of the buffer", () => {
  const node = createElement("view");
  const atlas = loadPointAtlas(40, 8, 8, new Uint8Array(4 * 64));
  // A view into a larger buffer: its offset has to reach the host.
  const words = new Int32Array(new ArrayBuffer(32), 8, 6);
  words.set([(-3 & 0xffff) | (7 << 16), 2, (300 & 0xffff) | (-9 << 16), 1, 0, 3]);
  setPoints(node, atlas, words, 2);
  setPoints(node, atlas, words);
  setPoints(node, atlas, words, 0);
  setPoints(undefined, atlas, words);
  expect(calls).toEqual([
    [node.id, 40, [-3, 7, 2, 0, 300, -9, 1, 0]],
    [node.id, 40, [-3, 7, 2, 0, 300, -9, 1, 0, 0, 0, 3, 0]],
    [node.id, 40, []],
  ]);
});

test("a host without the op draws no points", () => {
  install(false);
  const atlas = loadPointAtlas(40, 8, 8, new Uint8Array(64));
  expect(() => setPoints(createElement("view"), atlas, new Int32Array(2))).not.toThrow();
});
