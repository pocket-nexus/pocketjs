/**
 * The references of one function in the phase "owned", and what Rust makes of them: the
 * names a place is reached through, when two places can be borrowed together, and which
 * references are in use where.
 *
 * A reference local that is declared without a value names one of several places: at a
 * statement, those of the bindings that reach it.
 */

import { unreachable } from "../support/assert.ts";
import type { CapId, MirLocalId } from "../support/ids.ts";
import { elementOf, forgetIndices } from "./dataflow-places.ts";
import { below, LateBindings } from "./dataflow-bindings.ts";
import { liveLocals, withSources } from "./dataflow-live.ts";
import type { MatchPattern, MirBlock, MirFn, MirProgram, MirStmt, Operand, Place, Projection, Rvalue } from "./nodes.ts";
import type { TypeInterner } from "../types/interner.ts";
import { placesOverlap, placeType } from "./place.ts";
import { rtOpInfo } from "./rtops.ts";
import { forEachStmt, rvalueOf } from "./walk.ts";

/** A reference a statement makes, or an array it holds one to while its body runs. */
interface Reference {
  /** What it refers to, as the statement names it. */
  readonly to: Place;
  /** False when it refers to some part of the place. */
  readonly exact: boolean;
  readonly exclusive: boolean;
  /** The statement or arm that makes several references to distinct parts of one value. */
  readonly maker: object | null;
}

/** One way to read a place: in terms of each name it is reached through, and the reference locals among them. */
interface Route {
  /** The place as it is written first, the storage last. */
  readonly places: readonly Place[];
  /** Those of parameters not included. */
  readonly names: readonly MirLocalId[];
}

export class OwnedNames {
  readonly late: LateBindings;
  private readonly references = new Map<MirLocalId, Reference>();
  /** The local that is in use as long as the statement goes on to another turn. */
  private readonly turning = new Map<MirStmt, MirLocalId>();
  /** The locals that hold a copy of a cell, whose reason depends on where the copy is in use. */
  private readonly snapshots = new Set<MirLocalId>();
  /** Of the references and the snapshots. */
  private readonly live;
  /** With the references each one is derived from. */
  private readonly inUse = new Map<MirStmt, ReadonlySet<MirLocalId>>();

  constructor(
    readonly program: MirProgram,
    readonly types: TypeInterner,
    readonly fn: MirFn,
    readonly body: MirBlock,
  ) {
    forEachStmt(body, (stmt) => this.collect(stmt));
    this.late = new LateBindings(body);
    this.live = liveLocals(fn, body, { iterates: (loop) => this.turning.get(loop) ?? null, tracks: (local) => this.snapshots.has(local) || this.sourcesOf(local).length > 0 });
  }

  /** The references in use once the statement has its operands, those it makes included. */
  liveAt(stmt: MirStmt): readonly MirLocalId[] {
    return [...this.usedAfter(stmt)].filter((local) => this.sourcesOf(local).length > 0);
  }

  /** The references in use once the statement has its operands, with those they are derived from, and the snapshots. */
  usedAfter(stmt: MirStmt): ReadonlySet<MirLocalId> {
    let found = this.inUse.get(stmt);
    if (found === undefined) this.inUse.set(stmt, (found = withSources(this.live.within(stmt), (local) => (this.sourcesOf(local).length === 0 ? [] : this.namesAt(this.held(local), stmt)))));
    return found;
  }

  /** What the local refers to, as the statements that make the reference name it. Empty for a local that is no reference. */
  private sourcesOf(local: MirLocalId): readonly Place[] {
    const reference = this.references.get(local);
    return reference === undefined ? this.late.of(local).map(({ place }) => place) : [reference.to];
  }

  /** For a reference or a snapshot. */
  isLiveAfter(stmt: MirStmt, local: MirLocalId): boolean {
    return this.usedAfter(stmt).has(local);
  }

  isExclusive(local: MirLocalId): boolean {
    return this.references.get(local)?.exclusive === true;
  }

  /** What a live reference can borrow at the statement, in terms of the storage. */
  borrowedAt(local: MirLocalId, stmt: MirStmt): readonly Place[] {
    return this.routesAt(this.held(local), stmt).flatMap(({ places }) => places.at(-1) ?? []);
  }

  /** The place whose borrow the local holds: the array for the variable of a loop over copies, which has no name for it. */
  private held(local: MirLocalId): Place {
    const { binding, ty } = this.fn.locals.get(local);
    const reference = this.references.get(local);
    return reference !== undefined && binding === "value" ? reference.to : { base: { kind: "local", local }, proj: [], ty };
  }

  private isName(local: MirLocalId): boolean {
    return this.sourcesOf(local).length > 0 && this.fn.locals.get(local).binding !== "value";
  }

  /** The route as far as it is the same on every path: it ends at the storage, or at a reference local that is declared without a value. */
  private route(place: Place): Route {
    const places = [place];
    const names: MirLocalId[] = [];
    for (let at = place; at.base.kind === "local" && this.isName(at.base.local) && places.length <= this.fn.locals.length; places.push(at)) {
      names.push(at.base.local);
      const reference = this.references.get(at.base.local);
      if (reference === undefined) break;
      at = reference.exact ? below(reference.to, at) : reference.to;
    }
    return { places, names };
  }

  /** Every route the place can have at the statement. */
  private routesAt(place: Place, stmt: MirStmt): readonly Route[] {
    const first = this.route(place);
    const end = first.places.at(-1) ?? place;
    const on = this.late.placesAt(end, stmt);
    if (on.length === 0) return [first];
    return on.flatMap((next) => this.routesAt(next, stmt)).map(({ places, names }) => ({ places: [...first.places, ...places], names: [...first.names, ...names] }));
  }

  /** The storage of the place. A place below a reference local that is declared without a value stands for itself. */
  storage(place: Place): Place {
    return this.route(place).places.at(-1) ?? place;
  }

  storagesAt(place: Place, stmt: MirStmt): readonly Place[] {
    return this.routesAt(place, stmt).flatMap(({ places }) => places.at(-1) ?? []);
  }

  /** The reference locals the place is reached through at the statement, those of parameters not included. */
  namesAt(place: Place, stmt: MirStmt): readonly MirLocalId[] {
    return this.routesAt(place, stmt).flatMap(({ names }) => names);
  }

  /** The same without what a reference local that is declared without a value names. */
  names(place: Place): readonly MirLocalId[] {
    return this.route(place).names;
  }

  /** At the statement Rust allows no exclusive use of one place next to a use of the other. */
  clash(a: Place, b: Place, stmt: MirStmt): boolean {
    const others = this.routesAt(b, stmt);
    return this.routesAt(a, stmt).some((route) => others.some((other) => this.meet(route, other)));
  }

  /** The places are compared where the routes meet: at the nearest name both have, or at the storage. Names for distinct parts on the way there keep them apart. */
  private meet(a: Route, b: Route): boolean {
    const common = a.names.find((local) => b.names.includes(local));
    const before = ({ names }: Route) => (common === undefined ? names : names.slice(0, names.indexOf(common)));
    if (before(a).some((x) => before(b).some((y) => this.areParts(x, y)))) return false;
    const [x, y] = [a, b].map(({ places }) => (common === undefined ? places.at(-1) : places.find(({ base }) => base.kind === "local" && base.local === common)));
    return x !== undefined && y !== undefined && placesOverlap(this.borrowed(x), this.borrowed(y));
  }

  /** The same for a place and what a reference refers to. */
  clashWith(place: Place, local: MirLocalId, stmt: MirStmt): boolean {
    return this.sourcesOf(local).length > 0 && this.clash(place, this.held(local), stmt);
  }

  private areParts(a: MirLocalId, b: MirLocalId): boolean {
    const maker = this.references.get(a)?.maker ?? null;
    return maker !== null && maker === this.references.get(b)?.maker;
  }

  /**
   * The part of the storage a reference to the place borrows. Growable arrays give their
   * elements through a method, and enums through a pattern, each of the whole value. In a
   * fixed array the position does not count.
   */
  private borrowed(place: Place): Place {
    const env = { interner: this.types, tables: this.program, locals: this.fn.locals };
    const { base, proj } = place;
    const at = proj.findIndex((step, i) => {
      if (step.kind === "index") return this.types.get(placeType(env, base, proj.slice(0, i))).kind !== "fixed";
      if (step.kind === "unit") return step.instance.kind !== "const";
      return step.kind === "some" || step.kind === "variant" || step.kind === "variantField";
    });
    const part = at < 0 ? place : { ...place, proj: proj.slice(0, at) };
    return forgetIndices(part, (index) => index.kind !== "const" || index.value.kind === "int");
  }

  private collect(stmt: MirStmt): void {
    switch (stmt.kind) {
      case "let":
        return this.collectValue(stmt.local, stmt.value);
      case "forEach": {
        const { source, item } = stmt;
        if (source.kind !== "borrow" && source.kind !== "borrowMut") return;
        this.turning.set(stmt, item);
        const exclusive = source.kind === "borrowMut";
        const isCopy = this.fn.locals.get(item).binding === "value";
        this.references.set(item, { to: isCopy ? source.place : this.element(source.place, item), exact: true, exclusive, maker: null });
        return;
      }
      case "sortBy":
        this.turning.set(stmt, stmt.a);
        for (const local of [stmt.a, stmt.b]) this.references.set(local, { to: this.element(stmt.target, local), exact: true, exclusive: true, maker: stmt });
        return;
      case "match":
        for (const arm of stmt.arms) for (const { local, field } of arm.binds) this.bind(local, stmt.scrutinee, arm.pattern, field, arm);
        return;
      case "unwrap":
        for (const { local, field } of stmt.binds) this.bind(local, stmt.place, stmt.pattern, field, stmt);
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
      default:
        return unreachable(stmt, "statement");
    }
  }

  private element(array: Place, local: MirLocalId): Place {
    return { base: array.base, proj: [...array.proj, elementOf(local, this.types.usize)], ty: this.fn.locals.get(local).ty };
  }

  private bind(local: MirLocalId, place: Place, pattern: MatchPattern, field: string | null, maker: object): void {
    const { binding, ty } = this.fn.locals.get(local);
    const step = payloadStep(pattern, field);
    if (binding === "value" || step === null) return;
    this.references.set(local, { to: { base: place.base, proj: [...place.proj, step], ty }, exact: true, exclusive: binding === "mut", maker });
  }

  private collectValue(local: MirLocalId, value: Rvalue | null): void {
    if (value?.kind === "clone" && value.reason === "cell-snapshot") this.snapshots.add(local);
    if (value?.kind === "ref") this.references.set(local, { to: value.place, exact: true, exclusive: value.mutable, maker: null });
    if (value?.kind !== "call") return;
    const { retRef, params, ret } = this.program.fns.get(value.fn);
    if (retRef === null) return;
    const arg = retRef.kind === "param" ? value.args[params.indexOf(retRef.local)] : undefined;
    const to: Place | null = retRef.kind === "cap" ? { base: retRef, proj: [], ty: ret } : arg === undefined || arg.kind === "const" ? null : arg.place;
    if (to !== null) this.references.set(local, { to, exact: false, exclusive: false, maker: null });
  }
}

/** The part of the matched value a bind receives; null for a pattern without parts. */
export function payloadStep(pattern: MatchPattern, field: string | null): Projection | null {
  if (pattern.kind === "some") return { kind: "some" };
  if (pattern.kind !== "variant") return null;
  return field === null ? { kind: "variant", name: pattern.name } : { kind: "variantField", variant: pattern.name, field };
}

/** How each operand of a call or a runtime operation is passed; null for any other rvalue. */
export function passedOperands(program: MirProgram, value: Rvalue | null): readonly { readonly operand: Operand; readonly mode: "value" | "ref" | "mut" }[] | null {
  if (value?.kind === "call") {
    const { params, locals } = program.fns.get(value.fn);
    return value.args.flatMap((operand, i) => {
      const param = params[i];
      return param === undefined ? [] : [{ operand, mode: locals.get(param).binding }];
    });
  }
  if (value?.kind !== "rt") return null;
  const { params, rest } = rtOpInfo(value.op);
  return value.args.map((operand, i) => {
    const mode = params[i] ?? rest;
    return { operand, mode: mode === "ref" || mode === "mut" ? mode : "value" };
  });
}

/** The capabilities a statement hands to a callee or to the runtime as a whole. */
export function handedOver(program: MirProgram, stmt: MirStmt): ReadonlyMap<CapId, "shared" | "exclusive"> {
  const handed = new Map<CapId, "shared" | "exclusive">();
  const value = rvalueOf(stmt);
  if (value?.kind === "call") for (const { cap, mode } of program.fns.get(value.fn).caps) handed.set(cap, mode);
  if (value?.kind !== "rt") return handed;
  for (const { cap, mode } of rtOpInfo(value.op).caps) {
    if (cap !== "unit") continue;
    for (const arg of value.statics) {
      if (arg.kind === "unit") handed.set(program.units.get(arg.unit).cap, mode);
      if (arg.kind === "cell") handed.set(program.units.get(program.cells.get(arg.cell).unit).cap, mode);
    }
  }
  return handed;
}
