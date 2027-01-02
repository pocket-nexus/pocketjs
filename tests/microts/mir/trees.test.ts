// The sets and the index of places the analyses share, against the plain definitions.

import { expect, test } from "bun:test";
import { containsPlace, writtenAlike } from "../../../microts/compiler/mir/dataflow-places.ts";
import { BitTree } from "../../../microts/compiler/mir/bit-tree.ts";
import { PlaceTree } from "../../../microts/compiler/mir/place-tree.ts";
import { placesOverlap } from "../../../microts/compiler/mir/place.ts";
import type { Operand, Place, PlaceBase, Projection } from "../../../microts/compiler/mir/nodes.ts";
import { type CapId, type CellId, idOf, type MirLocalId, type TyId } from "../../../microts/compiler/support/ids.ts";

/** A generator of numbers below `bound` that gives the same ones on every run. */
function numbers(seed: number): (bound: number) => number {
  let state = seed;
  return (bound) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 8) % bound;
  };
}

test.each([1, 32, 33, 256, 257, 5000])("sets of numbers below %i hold what a set holds", (capacity) => {
  const next = numbers(capacity);
  const pairs = Array.from({ length: 4 }, () => ({ tree: new BitTree(capacity), plain: new Set<number>() }));
  for (let turn = 0; turn < 600; turn++) {
    const [into, from] = [pairs[next(4)], pairs[next(4)]];
    if (into === undefined || from === undefined) throw new Error("there are four sets");
    const i = next(capacity);
    switch (next(5)) {
      case 0:
        into.tree.clear(i);
        into.plain.delete(i);
        break;
      case 1: {
        const before = into.plain.size;
        const changed = into.tree.unionWith(from.tree);
        for (const each of from.plain) into.plain.add(each);
        expect(changed).toBe(into.plain.size > before);
        break;
      }
      case 2:
        // The copy and its original change independently from here on.
        if (into !== from) {
          into.tree = from.tree.clone();
          into.plain = new Set(from.plain);
        }
        break;
      default:
        into.tree.set(i);
        into.plain.add(i);
    }
    expect(into.tree.has(i)).toBe(into.plain.has(i));
  }
  for (const { tree, plain } of pairs) {
    expect([...tree]).toEqual([...plain].sort((a, b) => a - b));
    expect(tree.isEmpty).toBe(plain.size === 0);
  }
});

test("a set that gets empty again is the empty one", () => {
  const set = new BitTree(5000);
  for (const i of [3, 700, 4999]) set.set(i);
  for (const i of [3, 700, 4999]) set.clear(i);
  expect(set.isEmpty).toBe(true);
  expect(() => set.set(5000)).toThrow();
});

const TY = idOf<TyId>(0);
const localPlace = (local: number): Place => ({ base: { kind: "local", local: idOf<MirLocalId>(local) }, proj: [], ty: TY });
const atLocal = (local: number): Operand => ({ kind: "read", place: localPlace(local) });
const atConst = (value: bigint): Operand => ({ kind: "const", value: { kind: "int", value }, ty: TY });

const BASES: readonly PlaceBase[] = [
  { kind: "local", local: idOf<MirLocalId>(0) },
  { kind: "local", local: idOf<MirLocalId>(1) },
  { kind: "cap", cap: idOf<CapId>(0) },
  { kind: "cap", cap: idOf<CapId>(1) },
  { kind: "cell", cell: idOf<CellId>(0), instance: atLocal(5), access: "tracked" },
];
const STEPS: readonly Projection[] = [
  { kind: "field", name: "a" },
  { kind: "field", name: "b" },
  { kind: "index", index: atConst(0n) },
  { kind: "index", index: atConst(1n) },
  { kind: "index", index: atLocal(5) },
  { kind: "index", index: atLocal(6) },
  { kind: "some" },
  { kind: "variantField", variant: "v", field: "x" },
  { kind: "variantField", variant: "v", field: "y" },
  { kind: "variantField", variant: "w", field: "x" },
  { kind: "unit", instance: atLocal(5) },
  { kind: "cell", cell: idOf<CellId>(0) },
  { kind: "cell", cell: idOf<CellId>(1) },
];

test("the index of places finds what the definitions say", () => {
  const next = numbers(7);
  const pick = <T>(list: readonly T[]): T => list[next(list.length)] as T;
  const places = Array.from({ length: 400 }, (): Place => ({ base: pick(BASES), proj: Array.from({ length: next(4) }, () => pick(STEPS)), ty: TY }));
  const tree = new PlaceTree<Place>();
  for (const place of places) tree.add(place, place);
  const texts = (found: readonly Place[]) => new Set(found.map((place) => places.indexOf(place)));
  for (const place of places) {
    expect(texts(tree.overlapping(place))).toEqual(texts(places.filter((other) => placesOverlap(other, place))));
    expect(texts(tree.at(place))).toEqual(texts(places.filter((other) => writtenAlike(other, place))));
    // The tree can find more: a place of a cell is a part of the capability that holds it.
    const within = new Set(tree.within(place));
    for (const other of places) if (containsPlace(place, other)) expect(within.has(other)).toBe(true);
  }
});
