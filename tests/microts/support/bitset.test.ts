import { expect, test } from "bun:test";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import { BitSet } from "../../../microts/compiler/support/bitset.ts";
import { random } from "./random.ts";

test("members at word boundaries", () => {
  const edges = [0, 31, 32, 63, 64, 99];
  const s = new BitSet(100);
  for (const i of edges) expect(s.set(i)).toBe(true);
  for (const i of edges) expect(s.set(i)).toBe(false);
  for (let i = 0; i < 100; i++) expect(s.has(i)).toBe(edges.includes(i));
  expect([...s]).toEqual(edges);
  expect(s.size).toBe(6);
  for (const i of edges) expect(s.clear(i)).toBe(true);
  expect(s.clear(31)).toBe(false);
  expect(s.isEmpty).toBe(true);
});

test("capacity 0, a full word and a large set", () => {
  const none = new BitSet(0);
  expect([none.size, none.isEmpty, [...none]]).toEqual([0, true, []]);
  expect(none.equals(new BitSet(0))).toBe(true);
  const range = (n: number) => Array.from({ length: n }, (_, i) => i);
  for (const n of [32, 33, 5000]) {
    const full = BitSet.of(n, range(n));
    expect(full.size).toBe(n);
    expect([...full]).toEqual(range(n));
  }
});

test("indices outside the capacity are a bug", () => {
  const s = new BitSet(40);
  for (const i of [-1, 40, 1.5, Number.NaN]) {
    expect(() => s.has(i)).toThrow(CompilerBug);
    expect(() => s.set(i)).toThrow(CompilerBug);
    expect(() => s.clear(i)).toThrow(CompilerBug);
  }
  expect(() => new BitSet(-1)).toThrow(CompilerBug);
});

test("set operations report whether the receiver changed", () => {
  const a = BitSet.of(70, [1, 31, 69]);
  const b = BitSet.of(70, [31, 32]);
  expect(a.unionWith(b)).toBe(true);
  expect([...a]).toEqual([1, 31, 32, 69]);
  expect(a.unionWith(b)).toBe(false);
  expect(a.subtract(BitSet.of(70, [1, 2]))).toBe(true);
  expect(a.subtract(BitSet.of(70, [1, 2]))).toBe(false);
  expect(a.intersectWith(b)).toBe(true);
  expect(a.intersectWith(b)).toBe(false);
  expect(a.equals(b)).toBe(true);
  expect(() => a.unionWith(new BitSet(71))).toThrow(CompilerBug);
  expect(new BitSet(70).equals(new BitSet(71))).toBe(false);
});

test("a clone is independent", () => {
  const a = BitSet.of(33, [32]);
  const b = a.clone();
  b.set(0);
  expect([...a]).toEqual([32]);
  expect([...b]).toEqual([0, 32]);
});

test("iteration observes changes above the current member", () => {
  const visit = (seed: number[], step: (s: BitSet, i: number) => void): number[] => {
    const s = BitSet.of(96, seed);
    const seen: number[] = [];
    for (const i of s) {
      seen.push(i);
      step(s, i);
    }
    return seen;
  };
  expect(visit([1, 2, 40], (s, i) => { if (i === 1) { s.clear(2); s.clear(40); } })).toEqual([1]);
  expect(visit([1], (s, i) => { if (i === 1) { s.set(0); s.set(5); s.set(31); s.set(64); } })).toEqual([1, 5, 31, 64]);
  expect(visit([31, 32], (s, i) => { if (i === 31) s.set(30); })).toEqual([31, 32]);
});

test("a capacity beyond 32-bit indexing is a bug", () => {
  for (const capacity of [2 ** 31 + 1, 2 ** 32, Number.POSITIVE_INFINITY]) {
    expect(() => new BitSet(capacity)).toThrow(CompilerBug);
  }
});

test("agrees with Set on pseudo-random operations", () => {
  const capacity = 131;
  const next = random(7);
  const pick = () => Array.from({ length: next(capacity) }, () => next(capacity));
  const sorted = (s: Iterable<number>) => [...s].sort((a, b) => a - b);
  for (let round = 0; round < 200; round++) {
    const [x, y] = [new Set(pick()), new Set(pick())];
    const expected = [x.union(y), x.intersection(y), x.difference(y)];
    const bits = expected.map(() => BitSet.of(capacity, x));
    const other = BitSet.of(capacity, y);
    const changed = [bits[0]?.unionWith(other), bits[1]?.intersectWith(other), bits[2]?.subtract(other)];
    expect(bits.map((b) => [...b])).toEqual(expected.map(sorted));
    expect(bits.map((b) => b.size)).toEqual(expected.map((e) => e.size));
    expect(changed).toEqual(expected.map((e) => e.size !== x.size));
  }
});
