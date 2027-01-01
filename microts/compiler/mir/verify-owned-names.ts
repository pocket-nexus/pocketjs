/**
 * The references of one function in the phase "owned", and what Rust makes of them: the
 * names a place is reached through, when two places can be borrowed together, and which
 * references are in use where.
 */

import { unreachable } from "../support/assert.ts";
import type { BitSet } from "../support/bitset.ts";
import type { CapId, MirLocalId } from "../support/ids.ts";
import { elementOf, forgetIndices } from "./dataflow-places.ts";
import { liveLocals } from "./dataflow-live.ts";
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

export class OwnedNames {
  private readonly references = new Map<MirLocalId, Reference>();
  /** The local that is in use as long as the statement goes on to another turn. */
  private readonly turning = new Map<MirStmt, MirLocalId>();
  private readonly live;

  constructor(
    readonly program: MirProgram,
    readonly types: TypeInterner,
    readonly fn: MirFn,
    readonly body: MirBlock,
  ) {
    forEachStmt(body, (stmt) => this.collect(stmt));
    const needs = (local: MirLocalId) => {
      const reference = this.references.get(local);
      return reference === undefined ? [] : this.names(reference.to);
    };
    this.live = liveLocals(fn, body, { needs, iterates: (loop) => this.turning.get(loop) ?? null });
  }

  /** The references in use once the statement has its operands, those it makes included. */
  liveAt(stmt: MirStmt): readonly MirLocalId[] {
    return this.referencesIn(this.live.within(stmt));
  }

  private referencesIn(live: BitSet<MirLocalId>): readonly MirLocalId[] {
    return [...live].filter((local) => this.references.has(local));
  }

  isLiveAfter(stmt: MirStmt, local: MirLocalId): boolean {
    return this.live.within(stmt).has(local);
  }

  isExclusive(local: MirLocalId): boolean {
    return this.references.get(local)?.exclusive === true;
  }

  /** What a reference refers to, in terms of other names. */
  referent(local: MirLocalId): Place | null {
    return this.references.get(local)?.to ?? null;
  }

  /** The place in terms of each name it is reached through, the one it is written with first, and the storage last. */
  route(place: Place): readonly Place[] {
    const route = [place];
    for (let at = place; at.base.kind === "local" && route.length <= this.fn.locals.length; route.push(at)) {
      const reference = this.references.get(at.base.local);
      // The variable of a loop over copies is no reference, though the loop holds one.
      if (reference === undefined || this.fn.locals.get(at.base.local).binding === "value") break;
      at = reference.exact ? { base: reference.to.base, proj: [...reference.to.proj, ...at.proj], ty: at.ty } : reference.to;
    }
    return route;
  }

  storage(place: Place): Place {
    return this.route(place).at(-1) ?? place;
  }

  /** The reference locals on the route, those of parameters not included. */
  names(place: Place): readonly MirLocalId[] {
    return this.route(place).flatMap(({ base }) => (base.kind === "local" && this.references.has(base.local) && this.fn.locals.get(base.local).binding !== "value" ? [base.local] : []));
  }

  /** Rust allows no exclusive use of one place next to a use of the other. */
  clash(a: Place, b: Place): boolean {
    const [left, right] = [this.route(a), this.route(b)];
    const [through, others] = [this.names(a), this.names(b)];
    for (const name of through.filter((local) => others.includes(local))) {
      const [x, y] = [left, right].map((route) => route.find(({ base }) => base.kind === "local" && base.local === name));
      if (x !== undefined && y !== undefined) return placesOverlap(this.borrowed(x), this.borrowed(y));
    }
    const apart = through.some((x) => others.some((y) => x !== y && this.areParts(x, y)));
    return !apart && placesOverlap(this.borrowed(this.storage(a)), this.borrowed(this.storage(b)));
  }

  /** The same for a place and what a reference refers to. */
  clashWith(place: Place, local: MirLocalId): boolean {
    const held = this.references.get(local);
    if (held === undefined) return false;
    // The variable of a loop over copies has no name for the array.
    if (this.fn.locals.get(local).binding === "value") return this.clash(place, held.to);
    return this.clash(place, { base: { kind: "local", local }, proj: [], ty: this.fn.locals.get(local).ty });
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
