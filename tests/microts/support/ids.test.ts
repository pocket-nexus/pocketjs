import { expect, test } from "bun:test";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import { IdMap, idOf, IndexVec } from "../../../microts/compiler/support/ids.ts";
import type { DefId } from "../../../microts/compiler/support/ids.ts";

test("IndexVec issues dense ids in push order", () => {
  const table = new IndexVec<DefId, string>();
  expect(table.length).toBe(0);
  expect([...table.ids()]).toEqual([]);
  const a = table.push("a");
  const b = table.push("b");
  expect([a, b].map(Number)).toEqual([0, 1]);
  table.set(a, "A");
  expect([...table.values()]).toEqual(["A", "b"]);
  expect([...table.entries()]).toEqual([[a, "A"], [b, "b"]]);
  const upper = table.map((value, id) => `${value}${id}`);
  expect([...upper]).toEqual(["A0", "b1"]);
  expect([...table]).toEqual(["A", "b"]);
});

test("IndexVec rejects ids outside the table", () => {
  const table = new IndexVec<DefId, number>();
  table.push(1);
  for (const n of [-1, 1, 0.5, Number.NaN]) {
    const id = idOf<DefId>(n);
    expect(table.has(id)).toBe(false);
    expect(() => table.get(id)).toThrow(CompilerBug);
    expect(() => table.set(id, 0)).toThrow(CompilerBug);
  }
});

test("IndexVec returns stored undefined", () => {
  const table = new IndexVec<DefId, number | undefined>();
  expect(table.get(table.push(undefined))).toBeUndefined();
});

test("IndexVec iteration visits entries pushed while it runs", () => {
  const table = new IndexVec<DefId, number>();
  table.push(3);
  const seen: number[] = [];
  for (const value of table) {
    seen.push(value);
    if (value > 0) table.push(value - 1);
  }
  expect(seen).toEqual([3, 2, 1, 0]);
});

test("pushWith passes the id and rejects nested pushes", () => {
  const table = new IndexVec<DefId, { id: DefId }>();
  const id = table.pushWith((id) => ({ id }));
  expect(table.get(id).id).toBe(id);
  expect(() =>
    table.pushWith((id) => {
      table.push({ id });
      return { id };
    }),
  ).toThrow(CompilerBug);
});

test("IdMap keeps insertion order and throws on a missing id", () => {
  const map = new IdMap<DefId, string>();
  const [zero, five] = [idOf<DefId>(0), idOf<DefId>(5)];
  map.set(five, "five");
  map.set(zero, "zero");
  expect([...map.keys()]).toEqual([five, zero]);
  expect(map.get(five)).toBe("five");
  expect(map.getOrInsert(five, () => "other")).toBe("five");
  expect(map.delete(five)).toBe(true);
  expect(map.tryGet(five)).toBeUndefined();
  expect(() => map.get(five)).toThrow(CompilerBug);
  expect(map.getOrInsert(five, () => "new")).toBe("new");
  expect([...map]).toEqual([[zero, "zero"], [five, "new"]]);
  expect(map.size).toBe(2);
});

test("IdMap.getOrInsert rejects a callback that inserts the same id", () => {
  const map = new IdMap<DefId, object>();
  const id = idOf<DefId>(0);
  // Overwriting would leave the inner caller with a value that is not in the table.
  expect(() => map.getOrInsert(id, () => map.getOrInsert(id, () => ({})))).toThrow(CompilerBug);
  const other = idOf<DefId>(1);
  const outer = map.getOrInsert(other, () => ({ inner: map.getOrInsert(idOf<DefId>(2), () => ({})) }));
  expect(map.get(other)).toBe(outer);
});
