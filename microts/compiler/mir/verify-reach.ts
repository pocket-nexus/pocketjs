/**
 * What a place means when its base is a reference local, and what state a call touches.
 * The checks that compare places use both: a loop or a sort reaches its array under the
 * name it was given, under the name of a reference, and through the functions it calls.
 */

import { unreachable } from "../support/assert.ts";
import type { FnId, MirLocalId } from "../support/ids.ts";
import type { MatchPattern, MirFn, MirProgram, MirStmt, Operand, Place, Projection, Rvalue } from "./nodes.ts";
import type { RtOp, RtOpInfo } from "./rtops.ts";
import { samePlace } from "./dataflow-places.ts";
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
    const passed = new Set<MirLocalId>();
    let at = place;
    while (at.base.kind === "local") {
      const { local } = at.base;
      if (except.has(local)) return null;
      const referent = this.known.get(local);
      // In a damaged body a reference can refer to itself.
      if (referent === undefined || passed.has(local)) return at;
      passed.add(local);
      at = referent.exact ? { base: referent.place.base, proj: [...referent.place.proj, ...at.proj], ty: at.ty } : referent.place;
    }
    return at;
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
}

/** The places a statement itself touches. Making a reference is not a write: the uses of the reference are. */
export function touchesOf(program: MirProgram, fn: MirFn, stmt: MirStmt, rtInfo: (op: RtOp) => RtOpInfo): readonly Touch[] {
  const makesReference = rvalueOf(stmt)?.kind === "ref";
  const touches: Touch[] = [];
  forEachPlace(stmt, fn, (place, access) => void touches.push({ place, writes: !makesReference && writes(access) }));
  for (const { place } of implicitWrites(program, fn, stmt, rtInfo)) touches.push({ place, writes: true });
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

interface Lent {
  readonly fn: FnId;
  readonly param: number;
  readonly place: Place;
}

/** A function that lends a part of its parameter to itself writes at any depth. Past this many steps the whole counts as written. */
const DEPTH = 8;

/** What functions touch: the state of the program, and the places they are lent for writing. */
export class CallTouches {
  private readonly own = new Map<FnId, readonly Touch[]>();
  private readonly all = new Map<FnId, readonly Touch[]>();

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
      for (const fn of reached) for (const callee of this.callees(fn)) reached.add(callee);
      all = [...reached].flatMap((fn) => this.direct(fn));
      this.all.set(id, all);
    }
    return all;
  }

  /**
   * The places a statement touches. The argument for a `mut` parameter is written where the
   * callee writes: a method that changes one field of its object leaves the others alone.
   * The index operands below the argument are those of the callee.
   */
  at(fn: MirFn, stmt: MirStmt): readonly Touch[] {
    const touches = touchesOf(this.program, fn, stmt, this.rtInfo);
    const value = rvalueOf(stmt);
    if (value?.kind !== "call") return touches;
    const lent = mutOperands(this.program, value, this.rtInfo).flatMap(({ operand, index }) => (operand.kind === "const" ? [] : [{ fn: value.fn, param: index, place: operand.place }]));
    const own = touches.map((touch) => (lent.some(({ place }) => place === touch.place) ? { ...touch, writes: false } : touch));
    return [...own, ...this.writtenBelow(lent).map((place) => ({ place, writes: true }))];
  }

  private writtenBelow(lent: readonly Lent[]): readonly Place[] {
    const found: Place[] = [];
    const visited: Lent[] = [];
    // The iteration visits what the callees pass on and is added while it runs.
    const pending = [...lent];
    for (const at of pending) {
      if (visited.some((other) => other.fn === at.fn && other.param === at.param && samePlace(other.place, at.place))) continue;
      visited.push(at);
      const fn = this.program.fns.get(at.fn);
      const param = fn.params[at.param];
      if (fn.body === null || param === undefined || at.place.proj.length > DEPTH) {
        found.push(at.place);
        continue;
      }
      const referents = new Referents(this.program, fn);
      const inCaller = (place: Place): Place | null => {
        const { base, proj, ty } = referents.resolve(place) ?? place;
        return base.kind === "local" && base.local === param ? { base: at.place.base, proj: [...at.place.proj, ...proj], ty } : null;
      };
      forEachStmt(fn.body, (stmt) => {
        const value = rvalueOf(stmt);
        const passed = value?.kind === "call" ? mutOperands(this.program, value, this.rtInfo) : [];
        for (const { place, writes } of touchesOf(this.program, fn, stmt, this.rtInfo)) {
          const target = writes ? inCaller(place) : null;
          if (target === null) continue;
          const inner = passed.find(({ operand }) => operand.kind !== "const" && operand.place === place);
          if (value?.kind === "call" && inner !== undefined) pending.push({ fn: value.fn, param: inner.index, place: target });
          else found.push(target);
        }
      });
    }
    return found;
  }

  private direct(id: FnId): readonly Touch[] {
    let own = this.own.get(id);
    if (own === undefined) {
      own = this.collect(this.program.fns.get(id));
      this.own.set(id, own);
    }
    return own;
  }

  private collect(fn: MirFn): readonly Touch[] {
    if (fn.body === null) return [];
    const referents = new Referents(this.program, fn);
    const found: Touch[] = [];
    forEachStmt(fn.body, (stmt) => {
      for (const { place, writes } of this.at(fn, stmt)) {
        const target = referents.resolve(place);
        if (target !== null && (target.base.kind === "cell" || target.base.kind === "cap")) found.push({ place: target, writes });
      }
    });
    return found;
  }

  private callees(id: FnId): readonly FnId[] {
    const { body } = this.program.fns.get(id);
    const callees: FnId[] = [];
    if (body !== null) {
      forEachStmt(body, (stmt) => {
        const value = rvalueOf(stmt);
        if (value !== null) callees.push(...calleesOf(value));
      });
    }
    return callees;
  }
}
