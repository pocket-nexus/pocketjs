// How the release of a group gets back to a type of place whose values can have no place of
// their own type: see `Place::next` in `link.rs` of the runtime crate.

import { canLack, placesIn, type PlaceTree, type PlaceType } from "./link-groups.ts";

export class Returns {
  /** The types of place in the values of each one. */
  private readonly next: ReadonlyMap<PlaceType, ReadonlySet<PlaceType>>;
  /** Those whose values can have no place of their own type. */
  private readonly lacking: ReadonlySet<PlaceType>;
  /** Those of `lacking` whose values lead back to them over others of it. */
  private readonly returning: ReadonlySet<PlaceType>;
  private readonly isRing: boolean;

  constructor(
    private readonly places: readonly PlaceType[],
    inside: (place: PlaceType) => PlaceTree | null,
  ) {
    const trees = new Map(places.map((place) => [place, inside(place)]));
    this.next = new Map(Array.from(trees, ([place, tree]) => [place, tree === null ? new Set<PlaceType>() : placesIn(tree)]));
    this.lacking = new Set(places.filter((place) => {
      const tree = trees.get(place) ?? null;
      return tree !== null && canLack(tree, place);
    }));
    this.returning = new Set([...this.lacking].filter((place) => this.leadsBack(place)));
    this.isRing = places.every((place) => this.next.get(place)?.size === 1);
  }

  /** The values of the place can have their next one behind a place of another type. */
  comesBack(place: PlaceType): boolean {
    return this.returning.has(place);
  }

  /** The depth of the stack at which a value without a next one is drained does not depend on the value. */
  isBounded(place: PlaceType): boolean {
    return !this.returning.has(place) || this.places.length <= 2 || this.isRing;
  }

  /** The types of place in the values of `from` that are the nearest to `to`: `to` itself where it is one of them. */
  wayTo(from: PlaceType, to: PlaceType): ReadonlySet<PlaceType> {
    const distances = this.distancesTo(to);
    const others = [...(this.next.get(from) ?? [])].filter((place) => from !== to || place !== to);
    const nearest = Math.min(...others.map((place) => distances.get(place) ?? Infinity));
    return new Set(others.filter((place) => distances.get(place) === nearest));
  }

  /** The pairs of types of which the values of the first have to find a place of the second. */
  leads(): readonly (readonly [from: PlaceType, to: PlaceType])[] {
    return [...this.returning].flatMap((to) => {
      const found = new Set<PlaceType>(this.wayTo(to, to));
      // The iteration visits the places that are added while it runs.
      for (const from of found) for (const place of this.wayTo(from, to)) if (place !== to) found.add(place);
      return [...found].map((from) => [from, to] as const);
    });
  }

  /** How many places are between the values of each type and one of the type `to`: 0 for `to`. */
  private distancesTo(to: PlaceType): ReadonlyMap<PlaceType, number> {
    const distances = new Map([[to, 0]]);
    // The iteration visits the places that are added while it runs.
    for (const [near, distance] of distances) {
      for (const [place, next] of this.next) if (!distances.has(place) && next.has(near)) distances.set(place, distance + 1);
    }
    return distances;
  }

  private leadsBack(place: PlaceType): boolean {
    const leadsTo = (from: PlaceType) => [...(this.next.get(from) ?? [])].filter((other) => other !== from && this.lacking.has(other));
    const seen = new Set(leadsTo(place));
    for (const next of seen) for (const other of leadsTo(next)) seen.add(other);
    return seen.has(place);
  }
}
