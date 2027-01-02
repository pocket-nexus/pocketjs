/**
 * The accesses of one statement by what they reach. An array literal can have thousands of
 * operands, and a question about one of them concerns the few that reach the same storage.
 */

import type { MirLocalId } from "../../support/ids.ts";
import type { Place } from "../../mir/nodes.ts";
import { PlaceTree } from "../../mir/place-tree.ts";
import type { Access } from "./access.ts";
import type { Storage } from "./alias.ts";

/** With fewer accesses a look at each of them takes less time than an index. */
const FEW = 8;

export class NearAccesses {
  private index: { readonly byPlace: PlaceTree<Access>; readonly byName: ReadonlyMap<MirLocalId, readonly Access[]> } | null = null;

  /** `partOf`: what a reference to the place borrows. Two places overlap only when these parts do. */
  constructor(
    readonly all: readonly Access[],
    private readonly partOf: (place: Place) => Place,
  ) {}

  /** Every access that can share storage with the place, and some that do not. In no particular order; one can come twice. */
  near({ place, via }: Storage): readonly Access[] {
    if (this.all.length <= FEW) return this.all;
    this.index ??= this.build();
    const { byPlace, byName } = this.index;
    const found = [...byPlace.overlapping(this.partOf(place))];
    for (const local of via) for (const access of byName.get(local) ?? []) found.push(access);
    return found;
  }

  private build() {
    const byPlace = new PlaceTree<Access>();
    const byName = new Map<MirLocalId, Access[]>();
    for (const access of this.all) {
      byPlace.add(this.partOf(access.storage.place), access);
      for (const local of access.storage.via) {
        const known = byName.get(local);
        if (known === undefined) byName.set(local, [access]);
        else known.push(access);
      }
    }
    return { byPlace, byName };
  }
}
