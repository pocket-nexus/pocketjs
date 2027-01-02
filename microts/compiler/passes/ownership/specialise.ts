/**
 * A function for certain places of some parameters. The caller would lend a part of a
 * capability the callee receives as a whole, or two places that can be one object, which
 * Rust does not allow next to an exclusive use. The specialised function receives what is
 * around the places, the capability or a reference for writing, and names the places itself:
 * each parameter becomes a reference it makes, and the operands that select an element
 * become parameters.
 */

import { IndexVec, idOf, type FnId, type MirLocalId, type TyId } from "../../support/ids.ts";
import { op, rv } from "../../mir/construct.ts";
import type { CapUse, MirBlock, MirFn, MirLocal, MirStmt, Operand, Place } from "../../mir/nodes.ts";
import { samePlaceBy } from "../../mir/dataflow-places.ts";
import { constsEqual } from "../../mir/place.ts";
import { forEachOperandInPlace } from "../../mir/visit.ts";
import { settleCursors } from "./cursors.ts";
import { type Body, bodyOf, localPlace, newLocal, type OwnershipContext, setBinding } from "./context.ts";
import { withIndices } from "./edit.ts";
import type { CallEffects } from "./effects.ts";
import { normalise } from "./normalise.ts";

/** A parameter that goes, and the place it stands for. */
export interface Named {
  /** The position of the parameter. */
  readonly param: number;
  /** Rooted at a capability the callee has, or at `AROUND`. The operands in it are those of the caller. */
  readonly place: Place;
}

/** Stands for a new parameter: a place the caller lends for writing. No function has a local with this id. */
export const AROUND = idOf<MirLocalId>(-2);

export interface Request {
  readonly callee: FnId;
  readonly named: readonly Named[];
  /** The type of the new parameter. Null: no place needs it. */
  readonly around: TyId | null;
  /** The caller. */
  readonly from: FnId;
}

interface Specialisation extends Request {
  readonly fn: FnId;
}

/** A function as the phase "repr-selected" has it: what is known about the aliases of a parameter does not hold for a specialisation. */
interface Original {
  readonly body: MirBlock;
  readonly locals: readonly MirLocal[];
  /** The source function and the parameter positions in it, for a specialised function too. */
  readonly root: FnId;
}

/** A copy of a function, and how it differs in what it receives. */
export interface Copy {
  readonly fn: MirFn;
  readonly callee: FnId;
  /** The parameters that hold a value of their own where the function it is made from writes those of its caller. */
  readonly given?: ReadonlySet<MirLocalId>;
}

export class Specialiser {
  private readonly originals = new Map<FnId, Original>();
  private readonly made: Specialisation[] = [];
  /** For each copy, the function it is made from and the one that calls it. */
  private readonly origins = new Map<FnId, readonly FnId[]>();

  constructor(
    private readonly cx: OwnershipContext,
    private readonly effects: CallEffects,
  ) {}

  /** Keeps the function as it is, before the pass changes it. One without a parameter is never specialised, and one without a cursor has one form. */
  keep(fn: MirFn, root: FnId = fn.id): void {
    if (fn.body !== null && (fn.params.length > 0 || this.cx.cursorsOf(fn.id).size > 0)) this.originals.set(fn.id, { body: structuredClone(fn.body), locals: [...fn.locals].map((local) => ({ ...local })), root });
  }

  /**
   * The function to call, without the parameters that are named and with one more for what
   * is around their places and for each local of `selectors`, in this order. Null when each
   * specialisation of the function asks for one of places further inside, so that there is no
   * last one.
   */
  request(request: Request): FnId | null {
    const known = this.made.find((other) => other.callee === request.callee && sameParams(other.named, request.named) && sameShapes(other.named, request.named));
    if (known !== undefined) return known.fn;
    if (this.grows(request)) return null;
    const fn = this.make(request);
    this.made.push({ ...request, fn: fn.id });
    return fn.id;
  }

  /**
   * The request comes from a specialisation of the same function for the same parameters, where
   * one of them named a place around its new one and no other named a longer one. Without this
   * test a recursion that goes further inside at each call would not end. With it every chain
   * of requests does: an endless one names the same parameters again and again, its places grow
   * beyond each length, and a place grows by a step from one that is named already, so some
   * parameter gets a place inside its own of before.
   */
  private grows(request: Request): boolean {
    const root = this.rootOf(request.callee);
    const params = this.paramsOf(request);
    const makers = new Set<FnId>([request.from]);
    // The iteration reaches the functions that are added while it runs.
    for (const from of makers) {
      for (const origin of this.origins.get(from) ?? []) makers.add(origin);
      const maker = this.made.find(({ fn }) => fn === from);
      if (maker === undefined || this.rootOf(maker.callee) !== root) continue;
      const own = this.paramsOf(maker);
      if (own.length !== params.length || own.some((param, i) => param !== params[i])) continue;
      const lengths = maker.named.map(({ place }) => place.proj.length);
      const isInside = request.named.some(({ param, place }, i) => {
        const [before, length] = [maker.named[i], lengths[i]];
        return before !== undefined && length !== undefined && place.proj.length > length && sameShapes([before], [{ param, place: { ...place, proj: place.proj.slice(0, length) } }]);
      });
      if (isInside && request.named.every(({ place }, i) => place.proj.length >= (lengths[i] ?? 0))) return true;
    }
    return false;
  }

  /**
   * The parameters of the source function that are named. A copy has them under the same ids, at
   * other positions where an earlier one is named already. `AROUND` stands for a parameter that a
   * specialisation added.
   */
  private paramsOf({ callee, named }: Request): readonly MirLocalId[] {
    const { fns } = this.cx.program;
    const own = fns.get(this.rootOf(callee)).params;
    return named.map(({ param }) => {
      const local = fns.get(callee).params[param];
      return local !== undefined && own.includes(local) ? local : AROUND;
    });
  }

  private rootOf(fn: FnId): FnId {
    return this.originals.get(fn)?.root ?? fn;
  }

  private make({ callee: id, named, around, from }: Request): MirFn {
    const fn = this.copy(id, describe(this.cx, named), from);
    this.nameIn(fn, { callee: id, named, around, from });
    this.finish([{ fn, callee: id }]);
    return fn;
  }

  /**
   * In the function for the request the parameter with the position needs no copy: its place
   * keeps what is read through the parameter as it was when the call began.
   */
  lendsValue(request: Request, param: number): boolean {
    const { cx } = this;
    const body = this.original(request.callee);
    const local = body?.fn.params[param];
    if (body === null || local === undefined) return false;
    this.nameIn(body.fn, request);
    normalise(cx, body, this.effects, new Set());
    return body.fn.locals.get(local).binding === "ref";
  }

  /** Gives the function the parameters of the request. Its body is the original one of the callee. */
  private nameIn(fn: MirFn, { callee: id, named, around: type, from }: Request): void {
    const { cx } = this;
    const callee = cx.program.fns.get(id);
    const paramOf = ({ param }: Named) => callee.params[param] ?? cx.fail("a call lends a place to a parameter that does not exist", callee);
    const gone = named.map(paramOf);
    const isWritten = (each: Named) => callee.locals.get(paramOf(each)).binding === "mut";
    for (const each of named) fn.caps = withCap(fn.caps, each.place, isWritten(each));
    fn.params = callee.params.filter((param) => !gone.includes(param));

    const [first] = gone;
    if (first === undefined) return cx.fail("a function is specialised for no parameter", callee);
    const { span } = callee.locals.get(first);
    const around = type === null ? null : newLocal(fn, { name: "around", ty: type, span, binding: "mut" });
    if (around !== null) fn.params.push(around);
    const operands = new Map<MirLocalId, Operand>();
    for (const selector of selectors(...named.map(({ place }) => place))) {
      const { name, ty } = cx.program.fns.get(from).locals.get(selector);
      const local = newLocal(fn, { name, ty, span });
      fn.params.push(local);
      operands.set(selector, op.read(localPlace(fn, local)));
    }
    const declared = named.map((each): MirStmt => {
      const param = paramOf(each);
      const inner = withIndices(each.place, operands);
      const own = inner.base.kind === "local" && around !== null ? { ...inner, base: { kind: "local", local: around } as const } : inner;
      return { kind: "let", local: param, value: cx.isLentValue(id, param) ? rv.use(op.read(own)) : rv.ref(own, isWritten(each)), span };
    });
    bodyOf(fn)?.block.stmts.unshift(...declared);
  }

  /** The function in the form the phase "repr-selected" has it. Null for a function without a body. */
  original(id: FnId): Body | null {
    const original = this.originals.get(id);
    if (original === undefined) return null;
    const locals = new IndexVec<MirLocalId, MirLocal>();
    for (const local of original.locals) locals.push({ ...local });
    const block = structuredClone(original.body);
    return { fn: { ...this.cx.program.fns.get(id), locals, body: block }, block };
  }

  /** The cursors of the function that hold values after all: it has the form without them afterwards. */
  settle(id: FnId): ReadonlySet<MirLocalId> {
    const original = () => this.original(id) ?? this.cx.fail("a function with a cursor is not kept", this.cx.program.fns.get(id));
    return settleCursors(this.cx, this.effects, id, original, normalise);
  }

  /** A new function with the original body, to be edited and then finished. `from` is the function that calls it. */
  copy(id: FnId, suffix: string, from: FnId): MirFn {
    const { fns } = this.cx.program;
    const callee = fns.get(id);
    const original = this.original(id) ?? this.cx.fail("a function without a body can not be specialised", callee);
    const fn = fns.pushWith((next): MirFn => ({ ...original.fn, id: next, name: `${callee.name}.${suffix}`, caps: [...callee.caps], params: [...callee.params], retRef: null }));
    this.origins.set(fn, [id, from]);
    return fns.get(fn);
  }

  /**
   * Brings edited copies into the form the pass works on. Functions that call each other are
   * finished together: the form of one depends on what all of them do.
   */
  finish(copies: readonly Copy[]): void {
    const { cx } = this;
    for (const { fn, callee, given } of copies) {
      for (const param of given ?? []) setBinding(fn, param, "value");
      cx.setCursors(fn.id, cx.cursorsOf(callee));
      this.keep(fn, this.rootOf(callee));
      this.effects.add(fn);
    }
    for (const { fn, callee: id, given } of copies) {
      const body = bodyOf(fn);
      if (body !== null) normalise(cx, body, this.effects);
      const callee = cx.program.fns.get(id);
      for (const param of fn.params) if (callee.params.includes(param) && given?.has(param) !== true) setBinding(fn, param, callee.locals.get(param).binding);
      cx.setLent(fn.id, fn.params.filter((param) => cx.isLentValue(id, param) || cx.isLentValue(fn.id, param)));
    }
    // A reference that names one place after another can be in the way of what the copy does to the places it names.
    for (let settled = false; !settled; ) {
      settled = true;
      for (const { fn: { id } } of copies) if (this.settle(id).size > 0) settled = false;
    }
  }
}

/** The locals that select an element or an instance in the places, each once. */
export function selectors(...places: readonly Place[]): readonly MirLocalId[] {
  const found = new Set<MirLocalId>();
  for (const place of places) forEachOperandInPlace(place, (operand) => void (operand.kind !== "const" && operand.place.base.kind === "local" && found.add(operand.place.base.local)));
  return [...found];
}

function withCap(caps: readonly CapUse[], { base }: Place, exclusive: boolean): CapUse[] {
  return caps.map((use) => ({ cap: use.cap, mode: exclusive && base.kind === "cap" && base.cap === use.cap ? "exclusive" : use.mode }));
}

/** The places differ in the locals that select an element alone, and use one local twice at the same positions. */
function sameShapes(a: readonly Named[], b: readonly Named[]): boolean {
  const [left, right] = [a, b].map((named) => selectors(...named.map(({ place }) => place)));
  return left !== undefined && right !== undefined && a.length === b.length && a.every(({ place }, i) => {
    const other = b[i];
    return other !== undefined && sameShape(place, other.place, left, right);
  });
}

function sameParams(a: readonly Named[], b: readonly Named[]): boolean {
  return a.every(({ param }, i) => param === b[i]?.param);
}

/** `left` and `right` are the locals that select something in the places of each side. */
function sameShape(a: Place, b: Place, left: readonly MirLocalId[], right: readonly MirLocalId[]): boolean {
  return samePlaceBy(a, b, (x, y) => {
    if (x.kind === "const" || y.kind === "const") return x.kind === "const" && y.kind === "const" && constsEqual(x.value, y.value);
    return x.place.ty === y.place.ty && positionIn(left, x) === positionIn(right, y);
  });
}

function positionIn(locals: readonly MirLocalId[], operand: Exclude<Operand, { readonly kind: "const" }>): number {
  const { base } = operand.place;
  return base.kind === "local" ? locals.indexOf(base.local) : -1;
}

/** The innermost name in a place, for the name of the function. */
function describe({ program }: OwnershipContext, named: readonly Named[]): string {
  const names = named.map(({ place: { proj } }) => {
    for (const step of proj.toReversed()) {
      if (step.kind === "field") return step.name;
      if (step.kind === "cell") return program.cells.get(step.cell).name;
    }
    return null;
  });
  return `in_${names.find((name) => name !== null) ?? "one"}`;
}
