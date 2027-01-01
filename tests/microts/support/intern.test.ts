import { expect, test } from "bun:test";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import { idOf } from "../../../microts/compiler/support/ids.ts";
import type { SymId, TyId } from "../../../microts/compiler/support/ids.ts";
import { HASH_SEED, hashCombine, hashInts, hashString, Interner, type KeyOps, StringInterner } from "../../../microts/compiler/support/intern.ts";

const listOps: KeyOps<readonly number[]> = {
  hash: (key) => hashInts(key),
  equals: (a, b) => a.length === b.length && a.every((x, i) => x === b[i]),
};

test("equal keys share an id and ids follow first-seen order", () => {
  const t = new Interner<readonly number[], TyId>(listOps);
  const a = t.intern([1, 2]);
  const b = t.intern([2, 1]);
  const none = t.intern([]);
  expect([a, b, none].map(Number)).toEqual([0, 1, 2]);
  expect(t.intern([1, 2])).toBe(a);
  expect(t.lookup([2, 1])).toBe(b);
  expect(t.lookup([3])).toBeUndefined();
  expect(t.size).toBe(3);
  expect(t.get(b)).toEqual([2, 1]);
  expect([...t.entries()]).toEqual([[a, [1, 2]], [b, [2, 1]], [none, []]]);
  expect(t.has(idOf<TyId>(3))).toBe(false);
  expect(() => t.get(idOf<TyId>(3))).toThrow(CompilerBug);
});

test("colliding hashes do not merge keys", () => {
  const t = new Interner<readonly number[], TyId>({ hash: () => 0, equals: listOps.equals });
  const ids = Array.from({ length: 50 }, (_, i) => t.intern([i]));
  expect(new Set(ids).size).toBe(50);
  ids.forEach((id, i) => expect(t.intern([i])).toBe(id));
});

test("many keys", () => {
  const t = new Interner<readonly number[], TyId>(listOps);
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < 20_000; i++) expect(t.intern([i >> 7, i & 127]) === idOf<TyId>(i)).toBe(true);
  }
  expect(t.size).toBe(20_000);
});

test("StringInterner maps both ways", () => {
  const t = new StringInterner();
  const empty = t.intern("");
  const proto = t.intern("__proto__");
  expect(t.intern("")).toBe(empty);
  expect([t.get(empty), t.get(proto)]).toEqual(["", "__proto__"]);
  expect(t.lookup("absent")).toBeUndefined();
  expect(t.size).toBe(2);
  expect(() => t.get(idOf<SymId>(2))).toThrow(CompilerBug);
});

test("hashes are unsigned 32-bit, order-sensitive and stable", () => {
  const hashes = [hashInts([]), hashInts([0]), hashInts([0, 0]), hashInts([1, 2]), hashInts([2, 1])];
  expect(new Set(hashes).size).toBe(hashes.length);
  for (const h of [...hashes, hashCombine(HASH_SEED, -1), hashCombine(0, 2 ** 40), hashCombine(0, Number.NaN)]) {
    expect(Number.isInteger(h) && h >= 0 && h <= 0xffffffff).toBe(true);
  }
  expect(hashString("ab")).not.toBe(hashString("ba"));
  expect(hashString("")).not.toBe(hashString("\0"));
  const words = Array.from({ length: 10_000 }, (_, i) => hashString(`name${i}`));
  expect(new Set(words).size).toBeGreaterThan(9_990);
});

test("ids do not depend on hash values", () => {
  const keys = [[3], [1, 2], [], [2, 1], [3], [1], [1, 2]];
  const ids = (hash: KeyOps<readonly number[]>["hash"]) => {
    const t = new Interner<readonly number[], TyId>({ hash, equals: listOps.equals });
    return keys.map((key) => Number(t.intern(key)));
  };
  for (const hash of [listOps.hash, () => 0, (key: readonly number[]) => -key.length]) {
    expect(ids(hash)).toEqual([0, 1, 2, 3, 0, 4, 1]);
  }
});

test("lookup among colliding keys does not intern", () => {
  const t = new Interner<readonly number[], TyId>({ hash: () => 0, equals: listOps.equals });
  const a = t.intern([1]);
  expect(t.lookup([2])).toBeUndefined();
  expect(t.size).toBe(1);
  expect(t.lookup([1])).toBe(a);
});
