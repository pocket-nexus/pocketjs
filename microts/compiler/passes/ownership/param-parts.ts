/**
 * What a function writes, or uses at all, of the places it is lent, as paths below each
 * parameter. A function that lends a part of its parameter on does there what its callee
 * does, so the paths are the least solution over the calls.
 */

import { idOf, type FnId, type MirLocalId, type TyId } from "../../support/ids.ts";
import { type Graph, stronglyConnectedComponents } from "../../support/graph.ts";
import type { Place, Projection } from "../../mir/nodes.ts";
import { PlaceTree } from "../../mir/place-tree.ts";

/** A place the function lends to another one. */
export interface PassedOn {
  readonly place: Place;
  readonly callee: FnId;
  readonly param: number;
}

/** The places in one parameter the body of a function writes, or uses. */
export interface ParamUse {
  readonly places: readonly Place[];
  readonly passed: readonly PassedOn[];
}

/** A function that lends a part of its parameter to itself reaches any depth. Past this many steps the whole counts. */
const DEPTH = 8;

/** Every path starts here: the argument takes its place. */
const PARAM = { kind: "local", local: idOf<MirLocalId>(0) } as const;

interface Node {
  readonly use: ParamUse;
  readonly tree: PlaceTree<Place>;
  readonly paths: Place[];
}

export class ParamParts {
  private readonly known = new Map<FnId, Map<number, readonly Place[]>>();

  /** `useOf`: null for a parameter nothing is known about, all of which counts. */
  constructor(private readonly useOf: (fn: FnId, param: number) => ParamUse | null) {}

  /** The function may have other effects than before. */
  clear(): void {
    this.known.clear();
  }

  /** What the function does it to, of the place it is lent for the parameter. None of the places is inside another one. */
  of(fn: FnId, param: number, place: Place): readonly Place[] {
    const paths = this.known.get(fn)?.get(param) ?? this.solve(fn, param);
    return paths.map(({ proj, ty }) => (proj.length === 0 ? place : { base: place.base, proj: [...place.proj, ...proj], ty }));
  }

  private solve(fn: FnId, param: number): readonly Place[] {
    const nodes: { readonly fn: FnId; readonly param: number; readonly use: ParamUse | null }[] = [];
    const numbers = new Map<FnId, Map<number, number>>();
    const numberOf = (id: FnId, position: number): number => {
      const known = numbers.get(id)?.get(position);
      if (known !== undefined) return known;
      const next = nodes.length;
      numbers.set(id, (numbers.get(id) ?? new Map<number, number>()).set(position, next));
      nodes.push({ fn: id, param: position, use: this.useOf(id, position) });
      return next;
    };
    const isOpen = ({ callee, param: position }: PassedOn) => this.known.get(callee)?.has(position) !== true;
    numberOf(fn, param);
    // The iteration reaches the nodes that are added while it runs.
    const edges: number[][] = [];
    for (const { use } of nodes) edges.push((use?.passed ?? []).filter(isOpen).map(({ callee, param: position }) => numberOf(callee, position)));
    const graph: Graph<number> = { size: nodes.length, successors: (i) => edges[i] ?? [] };
    for (const { nodes: members } of stronglyConnectedComponents(graph)) {
      const component = members.flatMap((i) => nodes[i] ?? []);
      for (const [i, paths] of solveTogether(component.map(({ use }) => use), component, (callee, position) => this.known.get(callee)?.get(position)).entries()) {
        const node = component[i];
        if (node !== undefined) this.known.set(node.fn, (this.known.get(node.fn) ?? new Map<number, readonly Place[]>()).set(node.param, paths));
      }
    }
    return this.known.get(fn)?.get(param) ?? [];
  }
}

/** The paths of parameters that are lent to each other, or of one alone. Those of the other callees are known. */
function solveTogether(uses: readonly (ParamUse | null)[], members: readonly { readonly fn: FnId; readonly param: number }[], known: (fn: FnId, param: number) => readonly Place[] | undefined): readonly (readonly Place[])[] {
  const nodes = uses.map((use): Node => ({ use: use ?? { places: [], passed: [] }, tree: new PlaceTree(), paths: [] }));
  const lenders = nodes.map((): { readonly to: number; readonly prefix: Place }[] => []);
  const pending: { readonly at: number; readonly path: Place }[] = [];
  const add = (at: number, proj: readonly Projection[], ty: TyId) => {
    const path: Place = { base: PARAM, proj: [...proj], ty };
    const node = nodes[at];
    if (node === undefined || node.tree.at(path).length > 0) return;
    node.tree.add(path, path);
    node.paths.push(path);
    pending.push({ at, path });
  };
  for (const [i, { use }] of nodes.entries()) {
    for (const { proj, ty } of use.places) add(i, proj, ty);
    for (const { place, callee, param } of use.passed) {
      const member = members.findIndex((other) => other.fn === callee && other.param === param);
      if (member >= 0) lenders[member]?.push({ to: i, prefix: place });
      else for (const { proj, ty } of known(callee, param) ?? []) add(i, [...place.proj, ...proj], proj.length === 0 ? place.ty : ty);
    }
  }
  uses.forEach((use, i) => void (use === null && add(i, [], idOf<TyId>(0))));
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { at, path } = next;
    for (const { to, prefix } of lenders[at] ?? []) add(to, [...prefix.proj, ...path.proj].slice(0, DEPTH + 1), path.proj.length === 0 ? prefix.ty : path.ty);
  }
  return nodes.map(({ paths }) => outermost(paths));
}

/** Without the places that are part of another one in the list. */
export function outermost(places: readonly Place[]): readonly Place[] {
  const kept = new PlaceTree<Place>();
  return places
    .toSorted((a, b) => a.proj.length - b.proj.length)
    .filter((place) => {
      if (kept.around(place)) return false;
      kept.add(place, place);
      return true;
    });
}
