// What the reference locals of a function name, in terms of the storage behind them.

import { bug, unreachable } from "../../support/assert.ts";
import type { MirLocalId } from "../../support/ids.ts";
import { below, type BindingSite, LateBindings } from "../../mir/dataflow-bindings.ts";
import { elementOf, indexLocals } from "../../mir/dataflow-places.ts";
import type { MatchPattern, MirStmt, Place, Projection } from "../../mir/nodes.ts";
import { noteLeft } from "../../mir/notes.ts";
import { project } from "../../mir/place.ts";
import { forEachStmt } from "../../mir/visit.ts";
import type { Body, OwnershipContext } from "./context.ts";

export interface Storage {
  /** Rooted at a value local, a parameter, a capability or a static. The position of a loop stands as an index: see `elementOf`. */
  readonly place: Place;
  /** The reference locals the place was reached through, from the one it is written with to the first. */
  readonly via: readonly MirLocalId[];
  /** The place in terms of each local of `via`. */
  readonly below: readonly Place[];
  /** The place is the one these bindings of reference locals give. */
  readonly bound: readonly BindingSite[];
  /** The one among them of the local the place is written with. The others are behind the declaration of another reference, which has read them. */
  readonly last?: BindingSite | undefined;
}

interface Alias {
  /** As written at the declaration. */
  readonly place: Place;
  /** False: the local names some part of the place. */
  readonly exact: boolean;
  /** What declares the local together with others that name distinct parts of one value: an arm, an `unwrap`, a sort. */
  readonly pattern: object | null;
  /** The statement that makes the reference. What it names on the way to the storage is what it names there. */
  readonly stmt: MirStmt;
}

/** An alias the statements do not show, such as the result of a call. */
export interface PartOf {
  readonly local: MirLocalId;
  readonly place: Place;
  readonly stmt: MirStmt;
}

/**
 * Valid as long as the declarations of the body stay as they are. The places name their
 * elements by the locals of the declarations, which are not assigned again: see
 * normalise.ts.
 *
 * A reference local that is declared without a value has no place of its own: what it names
 * depends on the path. `resolve` stops there, and `all` follows each binding. A local that
 * goes along a list names a part of what it named before: that is some part of the place it
 * started with, so the whole of that place stands for it.
 */
export class Aliases {
  private readonly known = new Map<MirLocalId, Alias>();
  /** The locals that stand for a position. */
  private readonly positions = new Set<MirLocalId>();
  private readonly late: LateBindings;
  /** For each reference local without a value whether a binding of it goes through the local itself. */
  private readonly moving = new Map<MirLocalId, boolean>();

  constructor(
    private readonly cx: OwnershipContext,
    private readonly body: Body,
    parts: readonly PartOf[] = [],
  ) {
    forEachStmt(body.block, (stmt) => {
      cx.work.count(1);
      this.collect(stmt);
    });
    this.late = new LateBindings(body.block);
    for (const { local, place, stmt } of parts) this.known.set(local, { place, exact: false, pattern: null, stmt });
  }

  /** A statement that is added to the body and declares a reference. */
  declare(stmt: MirStmt): void {
    this.collect(stmt);
  }

  /** Every alias, in the order of the declarations; the ones that are bound later come last. */
  locals(): readonly MirLocalId[] {
    return [...this.known.keys(), ...this.late.locals()];
  }

  isAlias(local: MirLocalId): boolean {
    return this.known.has(local);
  }

  /** The local is a reference that is declared without a value: the place differs from path to path. */
  isBoundLater(local: MirLocalId): boolean {
    return this.late.of(local).length > 0;
  }

  /** The statements that bind a reference that is declared without a value. Empty for any other local. */
  bindingsOf(local: MirLocalId): readonly MirStmt[] {
    return this.late.of(local).map(({ stmt }) => stmt);
  }

  /** What the local names depends on the binding of another reference, or on its own. */
  followsBinding(local: MirLocalId): boolean {
    return this.of(local).via.some((via) => this.isBoundLater(via));
  }

  /** The place a local was declared with. */
  declared(local: MirLocalId): Place {
    return this.known.get(local)?.place ?? bug(`_${local} is no alias`);
  }

  /** Two names for distinct parts of one value. */
  private siblings(a: MirLocalId, b: MirLocalId): boolean {
    const pattern = this.known.get(a)?.pattern ?? null;
    return pattern !== null && pattern === this.known.get(b)?.pattern;
  }

  /**
   * The two places in terms of the nearest thing both are reached through: a reference, or
   * the storage itself. Null when names for distinct parts lead from there to the places.
   */
  meet(a: Storage, b: Storage): readonly [Place, Place] | null {
    const i = a.via.findIndex((local) => b.via.includes(local));
    const common = a.via[i];
    const j = common === undefined ? -1 : b.via.indexOf(common);
    const [left, right] = common === undefined ? [a.via, b.via] : [a.via.slice(0, i), b.via.slice(0, j)];
    if (left.some((x) => right.some((y) => this.siblings(x, y)))) return null;
    const [x, y] = [a.below[i], b.below[j]];
    return x !== undefined && y !== undefined ? [x, y] : [a.place, b.place];
  }

  resolve(place: Place): Storage {
    const via: MirLocalId[] = [];
    const parts: Place[] = [];
    let at = place;
    while (at.base.kind === "local") {
      const alias = this.known.get(at.base.local);
      const isLate = alias === undefined && this.isBoundLater(at.base.local);
      if (alias === undefined && !isLate) break;
      via.push(at.base.local);
      parts.push(at);
      if (alias === undefined) break;
      at = alias.exact ? below(alias.place, at) : alias.place;
    }
    return { place: at, via, below: parts, bound: [] };
  }

  /** What the place can be at some statement: one storage for each choice among the bindings on the way to it. */
  all(place: Place): readonly Storage[] {
    return this.follow(place, null, null);
  }

  /** What the place can be where the statement reads it. */
  at(place: Place, stmt: MirStmt): readonly Storage[] {
    return this.follow(place, stmt, null);
  }

  /** The storage is what the place can be at the statement. */
  reaches({ last }: Storage, stmt: MirStmt): boolean {
    return last === undefined || this.late.reaches(last, stmt);
  }

  /**
   * What a binding of a local that goes along a list leads to does not depend on the way to
   * it, so each one is followed once. `seen` records them below one binding of the place asked
   * for, and is null for this place.
   */
  private follow(place: Place, stmt: MirStmt | null, seen: Set<MirStmt> | null): readonly Storage[] {
    const first = this.resolve(place);
    const { base } = first.place;
    const sites = base.kind === "local" ? this.late.of(base.local) : [];
    if (base.kind !== "local" || sites.length === 0) return [first];
    const { local } = base;
    const isMoving = this.movesAlong(local);
    const maker = first.via.at(-2);
    // The reference before this one has read it where it was made.
    const read = maker === undefined ? stmt : (this.known.get(maker)?.stmt ?? null);
    return sites.filter((site) => read === null || this.late.isBefore(site, read)).flatMap((site) => {
      const known = seen ?? new Set<MirStmt>();
      if (isMoving && known.has(site.stmt)) return [];
      if (isMoving) known.add(site.stmt);
      return this.follow(isMoving ? site.place : below(site.place, first.place), site.stmt, known).map(({ place, via, below: parts, bound }) => ({
        place,
        via: [...first.via, ...via],
        below: [...first.below, ...parts],
        bound: [site, ...bound],
        last: maker === undefined ? site : undefined,
      }));
    });
  }

  /** One binding of the local names something that is reached through the local. */
  private movesAlong(local: MirLocalId): boolean {
    let found = this.moving.get(local);
    if (found === undefined) {
      const seen = new Set<MirLocalId>();
      const open = [local];
      // The iteration reaches the locals that are added while it runs.
      for (const at of open) {
        for (const { place } of this.late.of(at)) {
          const { base } = this.resolve(place).place;
          if (base.kind !== "local" || seen.has(base.local)) continue;
          seen.add(base.local);
          open.push(base.local);
        }
      }
      this.moving.set(local, (found = seen.has(local)));
    }
    return found;
  }

  of(local: MirLocalId): Storage {
    return this.resolve({ base: { kind: "local", local }, proj: [], ty: this.body.fn.locals.get(local).ty });
  }

  /** Everything the local names at some statement: one place, for a local that is declared with it. */
  allOf(local: MirLocalId): readonly Storage[] {
    return this.all({ base: { kind: "local", local }, proj: [], ty: this.body.fn.locals.get(local).ty });
  }

  /** The position of a loop is part of the place, which so has no form in the program. */
  hasPosition(place: Place): boolean {
    return indexLocals(place).some((local) => this.positions.has(local));
  }

  private collect(stmt: MirStmt): void {
    switch (stmt.kind) {
      case "let":
        if (stmt.value?.kind === "ref") this.add(stmt.local, stmt.value.place, stmt);
        return;
      case "forEach":
        if (stmt.source.kind !== "const") this.element(stmt.item, stmt.source.place, stmt);
        return;
      case "sortBy":
        this.element(stmt.a, stmt.target, stmt, stmt);
        this.element(stmt.b, stmt.target, stmt, stmt);
        return;
      case "match":
        for (const arm of stmt.arms) for (const { local, field } of arm.binds) this.payload(local, stmt.scrutinee, arm.pattern, field, stmt, arm);
        return;
      case "unwrap":
        for (const { local, field } of stmt.binds) this.payload(local, stmt.place, stmt.pattern, field, stmt, stmt);
        return;
      case "assign":
      case "eval":
      case "if":
      case "loop":
      case "forRange":
      case "block":
      case "break":
      case "continue":
      case "return":
      case "trap":
        return;
      case "note":
        return noteLeft();
      default:
        return unreachable(stmt, "statement");
    }
  }

  private element(local: MirLocalId, array: Place, stmt: MirStmt, owner: object | null = null): void {
    this.positions.add(local);
    this.add(local, project(this.cx.env(this.body.fn), array, elementOf(local, this.cx.types.usize)), stmt, owner);
  }

  private payload(local: MirLocalId, place: Place, pattern: MatchPattern, field: string | null, stmt: MirStmt, owner: object): void {
    this.add(local, project(this.cx.env(this.body.fn), place, payloadStep(pattern, field)), stmt, owner);
  }

  private add(local: MirLocalId, place: Place, stmt: MirStmt, pattern: object | null = null): void {
    if (this.body.fn.locals.get(local).binding !== "value") this.known.set(local, { place, exact: true, pattern, stmt });
  }
}

/** The projection to the part a bind receives. */
export function payloadStep(pattern: MatchPattern, field: string | null): Projection {
  switch (pattern.kind) {
    case "variant":
      return field === null ? { kind: "variant", name: pattern.name } : { kind: "variantField", variant: pattern.name, field };
    case "some":
      return { kind: "some" };
    case "none":
    case "const":
    case "default":
      return bug(`the pattern "${pattern.kind}" has no payload`);
    default:
      return unreachable(pattern, "pattern");
  }
}
