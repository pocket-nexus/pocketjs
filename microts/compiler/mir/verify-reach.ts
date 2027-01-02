/**
 * What a place means when its base is a reference local, and what state a call touches.
 * The checks that compare places use both: a loop or a sort reaches its array under the
 * name it was given, under the name of a reference, and through the functions it calls.
 */

import { unreachable } from "../support/assert.ts";
import type { FnId, MirLocalId } from "../support/ids.ts";
import type { MatchPattern, MirBlock, MirFn, MirProgram, MirStmt, Operand, Place, Projection, Rvalue } from "./nodes.ts";
import type { RtOp, RtOpInfo } from "./rtops.ts";
import { type PassedOn, PartUses, type PlaceUses } from "./part-uses.ts";
import { placesOverlap } from "./place.ts";
import { implicitWrites, mutOperands } from "./verify-args.ts";
import { calleesOf } from "./verify-refs.ts";
import { forEachPlace, forEachStmt, type PlaceAccess, rvalueOf } from "./walk.ts";

/** Where a reference local points: at the place, or for the result of a call somewhere in it. */
interface Referent {
  readonly place: Place;
  readonly exact: boolean;
}

const NONE: ReadonlySet<MirLocalId> = new Set();

/** The referents of the reference locals of one function. Those of its parameters are not known. */
export class Referents {
  private readonly known = new Map<MirLocalId, Referent>();

  constructor(
    private readonly program: MirProgram,
    private readonly fn: MirFn,
  ) {
    if (fn.body !== null) forEachStmt(fn.body, (stmt) => this.collect(stmt));
  }

  /**
   * The place in terms of the storage its base refers to, as far as it is known. Indices
   * keep the operands they were declared with, so only constants tell two apart. Null
   * when the place is reached through one of the locals `except`.
   */
  resolve(place: Place, except: ReadonlySet<MirLocalId> = NONE): Place | null {
    return this.find(place, except)?.place ?? null;
  }

  /** The touch in the same terms. Of a place that is only known to be somewhere in another one, the whole of that counts. */
  ofTouch(touch: Touch, except: ReadonlySet<MirLocalId> = NONE): Touch | null {
    const found = this.find(touch.place, except);
    return found === null ? null : { ...touch, place: found.place, lentTo: found.exact ? touch.lentTo : null };
  }

  private find(place: Place, except: ReadonlySet<MirLocalId>): Referent | null {
    const passed = new Set<MirLocalId>();
    let at = place;
    let exact = true;
    while (at.base.kind === "local") {
      const { local } = at.base;
      if (except.has(local)) return null;
      const referent = this.known.get(local);
      // In a damaged body a reference can refer to itself.
      if (referent === undefined || passed.has(local)) return { place: at, exact };
      passed.add(local);
      at = referent.exact ? { base: referent.place.base, proj: [...referent.place.proj, ...at.proj], ty: at.ty } : referent.place;
      exact &&= referent.exact;
    }
    return { place: at, exact };
  }

  private collect(stmt: MirStmt): void {
    switch (stmt.kind) {
      case "let": {
        const referent = stmt.value === null ? null : this.referentOf(stmt.value);
        if (referent !== null) this.known.set(stmt.local, referent);
        return;
      }
      case "forEach":
        if (stmt.source.kind !== "const") this.refer(stmt.item, below(stmt.source.place, anyElement(stmt.item, stmt.source)));
        return;
      case "sortBy":
        for (const local of [stmt.a, stmt.b]) this.refer(local, below(stmt.target, anyElement(local, { kind: "read", place: stmt.target })));
        return;
      case "match":
        for (const { pattern, binds } of stmt.arms) for (const { local, field } of binds) this.referTo(local, stmt.scrutinee, pattern, field);
        return;
      case "unwrap":
        for (const { local, field } of stmt.binds) this.referTo(local, stmt.place, stmt.pattern, field);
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
      case "note":
        return;
      default:
        return unreachable(stmt, "statement");
    }
  }

  private referTo(local: MirLocalId, place: Place, pattern: MatchPattern, field: string | null): void {
    const step = payloadStep(pattern, field);
    if (step !== null) this.refer(local, below(place, step));
  }

  private refer(local: MirLocalId, place: Place): void {
    if (this.fn.locals.get(local).binding !== "value") this.known.set(local, { place, exact: true });
  }

  /** What the value of a `let` refers to; null for a value of its own. */
  private referentOf(value: Rvalue): Referent | null {
    if (value.kind === "ref") return { place: value.place, exact: true };
    if (value.kind !== "call") return null;
    const { retRef, params, ret } = this.program.fns.get(value.fn);
    if (retRef === null) return null;
    if (retRef.kind === "cap") return { place: { base: retRef, proj: [], ty: ret }, exact: false };
    const argument = value.args[params.indexOf(retRef.local)];
    return argument === undefined || argument.kind === "const" ? null : { place: argument.place, exact: false };
  }
}

/** The type of the result is that of the longer place only in name: overlap does not read it. */
function below(place: Place, step: Projection): Place {
  return { base: place.base, proj: [...place.proj, step], ty: place.ty };
}

/** An element at a position that is not known: the index is an operand that equals no other. */
function anyElement(local: MirLocalId, { place }: Exclude<Operand, { readonly kind: "const" }>): Projection {
  return { kind: "index", index: { kind: "read", place: { base: { kind: "local", local }, proj: [], ty: place.ty } } };
}

function payloadStep(pattern: MatchPattern, field: string | null): Projection | null {
  switch (pattern.kind) {
    case "variant":
      return field === null ? { kind: "variant", name: pattern.name } : { kind: "variantField", variant: pattern.name, field };
    case "some":
      return { kind: "some" };
    case "none":
    case "const":
    case "default":
      return null;
    default:
      return unreachable(pattern, "pattern");
  }
}

export interface Touch {
  readonly place: Place;
  readonly writes: boolean;
  /** The place is lent to the parameter of this function, and written where the function writes it. Null: the whole place. */
  readonly lentTo: { readonly callee: FnId; readonly param: number } | null;
}

/** The places a statement itself touches. Making a reference is not a write: the uses of the reference are. */
export function touchesOf(program: MirProgram, fn: MirFn, stmt: MirStmt, rtInfo: (op: RtOp) => RtOpInfo): readonly Touch[] {
  const makesReference = rvalueOf(stmt)?.kind === "ref";
  const touches: Touch[] = [];
  forEachPlace(stmt, fn, (place, access) => void touches.push({ place, writes: !makesReference && writes(access), lentTo: null }));
  for (const { place } of implicitWrites(program, fn, stmt, rtInfo)) touches.push({ place, writes: true, lentTo: null });
  return touches;
}

/** Whether the access changes what the place holds or lets another function change it. */
export function writes(access: PlaceAccess): boolean {
  switch (access) {
    case "read":
    case "bind":
    case "borrow":
    case "name":
      return false;
    case "move":
    case "write":
    case "readWrite":
    case "borrowMut":
      return true;
    default:
      return unreachable(access, "place access");
  }
}

/** What a function does itself. */
interface Direct {
  /** In the state of the program. */
  readonly state: readonly Touch[];
  /** What it writes of each parameter. */
  readonly params: readonly PlaceUses[];
  readonly callees: readonly FnId[];
}

/** What functions touch: the state of the program, and the places they are lent for writing. */
export class CallTouches {
  /** The work of the searches through the calls. */
  visited = 0;
  private readonly own = new Map<FnId, Direct | null>();
  private readonly all = new Map<FnId, readonly Touch[]>();
  private readonly written = new PartUses(
    (fn, param) => this.direct(fn)?.params[param] ?? null,
    (work) => void (this.visited += work),
  );

  constructor(
    private readonly program: MirProgram,
    private readonly rtInfo: (op: RtOp) => RtOpInfo,
  ) {}

  /**
   * Cells and capabilities only. What a function reaches through a parameter is an
   * argument, which the caller has as a place of its own. The instance and index
   * operands are those of the function a place is in.
   */
  of(id: FnId): readonly Touch[] {
    let all = this.all.get(id);
    if (all === undefined) {
      const reached = new Set([id]);
      // The iteration visits the functions that are added while it runs.
      for (const fn of reached) for (const callee of this.direct(fn)?.callees ?? []) reached.add(callee);
      all = [...reached].flatMap((fn) => this.direct(fn)?.state ?? []);
      this.visited += reached.size;
      this.all.set(id, all);
    }
    return all;
  }

  /**
   * The places a statement touches. The argument for a `mut` parameter is written where the
   * callee writes: a method that changes one field of its object leaves the others alone.
   */
  at(fn: MirFn, stmt: MirStmt): readonly Touch[] {
    const touches = touchesOf(this.program, fn, stmt, this.rtInfo);
    const value = rvalueOf(stmt);
    if (value?.kind !== "call") return touches;
    const lent = mutOperands(this.program, value, this.rtInfo).flatMap(({ operand, index }): Touch[] => (operand.kind === "const" ? [] : [{ place: operand.place, writes: true, lentTo: { callee: value.fn, param: index } }]));
    const own = touches.map((touch) => (lent.some(({ place }) => place === touch.place) ? { ...touch, writes: false } : touch));
    return [...own, ...lent];
  }

  /** The touch may reach storage of the place. The index operands below an argument are those of the callee. */
  meets({ place, lentTo }: Touch, other: Place): boolean {
    return lentTo === null ? placesOverlap(place, other) : this.written.meets({ places: [], passed: [{ place, ...lentTo }] }, other);
  }

  /** Null for a function without a body. */
  private direct(id: FnId): Direct | null {
    let own = this.own.get(id);
    if (own === undefined) {
      const fn = this.program.fns.get(id);
      own = fn.body === null ? null : this.collect(fn, fn.body);
      this.own.set(id, own);
    }
    return own;
  }

  private collect(fn: MirFn, body: MirBlock): Direct {
    const referents = new Referents(this.program, fn);
    const state: Touch[] = [];
    const params = fn.params.map((local) => ({ local, places: [] as Place[], passed: [] as PassedOn[] }));
    const callees = new Set<FnId>();
    forEachStmt(body, (stmt) => {
      const value = rvalueOf(stmt);
      if (value !== null) for (const callee of calleesOf(value)) callees.add(callee);
      for (const touch of this.at(fn, stmt)) {
        const target = referents.ofTouch(touch);
        if (target === null) continue;
        const { base } = target.place;
        if (base.kind === "cell" || base.kind === "cap") state.push(target);
        const param = target.writes && base.kind === "local" ? params.find(({ local }) => local === base.local) : undefined;
        if (target.lentTo === null) param?.places.push(target.place);
        else param?.passed.push({ place: target.place, ...target.lentTo });
      }
    });
    return { state, params, callees: [...callees] };
  }
}
