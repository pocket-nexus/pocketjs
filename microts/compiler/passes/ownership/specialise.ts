/**
 * A function for one place of a parameter. The caller would lend a part of a capability
 * the callee receives as a whole, which Rust does not allow next to an exclusive use. The
 * specialised function names the part itself: the parameter becomes a reference it makes
 * from its own capability, and the operands that select an element become parameters.
 */

import { unreachable } from "../../support/assert.ts";
import { IndexVec, type FnId, type MirLocalId } from "../../support/ids.ts";
import { op, rv } from "../../mir/construct.ts";
import type { CapUse, MirBlock, MirFn, MirLocal, MirStmt, Operand, Place } from "../../mir/nodes.ts";
import { constsEqual } from "../../mir/place.ts";
import { forEachOperandInPlace } from "../../mir/visit.ts";
import { type Body, localPlace, newLocal, type OwnershipContext, setBinding } from "./context.ts";
import { withIndex } from "./edit.ts";
import type { CallEffects } from "./effects.ts";
import { normalise } from "./normalise.ts";

/** A call of the function with the place for the parameter. */
export interface Request {
  readonly callee: FnId;
  /** The position of the parameter. */
  readonly param: number;
  /** In terms of the caller, rooted at a capability. */
  readonly place: Place;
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

export class Specialiser {
  private readonly originals = new Map<FnId, Original>();
  private readonly made: Specialisation[] = [];

  constructor(
    private readonly cx: OwnershipContext,
    private readonly effects: CallEffects,
  ) {}

  /** Keeps the function as it is, before the pass changes it. */
  keep(fn: MirFn, root: FnId = fn.id): void {
    if (fn.body !== null) this.originals.set(fn.id, { body: structuredClone(fn.body), locals: [...fn.locals].map((local) => ({ ...local })), root });
  }

  /**
   * The function to call, without the parameter and with one more for each local of
   * `selectors`. Null when each specialisation of the function asks for one of a place
   * further inside, so that there is no last one.
   */
  request(request: Request): FnId | null {
    const known = this.made.find((other) => other.callee === request.callee && other.param === request.param && sameShape(other.place, request.place));
    if (known !== undefined) return known.fn;
    if (this.grows(request)) return null;
    const fn = this.make(request);
    this.made.push({ ...request, fn: fn.id });
    return fn.id;
  }

  /** The request comes from the specialisation of the same function for a place around the new one. */
  private grows(request: Request): boolean {
    const root = this.rootOf(request.callee);
    let from: FnId = request.from;
    for (;;) {
      const maker = this.made.find(({ fn }) => fn === from);
      if (maker === undefined) return false;
      const { place } = maker;
      const inside = place.proj.length < request.place.proj.length && sameShape(place, { ...request.place, proj: request.place.proj.slice(0, place.proj.length) });
      if (inside && this.rootOf(maker.callee) === root) return true;
      from = maker.from;
    }
  }

  private rootOf(fn: FnId): FnId {
    return this.originals.get(fn)?.root ?? fn;
  }

  private make({ callee: id, param: position, place, from }: Request): MirFn {
    const { cx } = this;
    const { program } = cx;
    const callee = program.fns.get(id);
    const original = this.originals.get(id);
    const param = callee.params[position];
    if (original === undefined || param === undefined) return cx.fail("a call lends a part of a capability to a function without a body", callee);

    const locals = new IndexVec<MirLocalId, MirLocal>();
    for (const local of original.locals) locals.push({ ...local });
    const block = structuredClone(original.body);
    const lentValue = cx.isLentValue(id, param);
    const exclusive = callee.locals.get(param).binding === "mut";
    const fnId = program.fns.pushWith((fn): MirFn => ({
      id: fn,
      name: `${callee.name}.in_${describe(cx, place)}`,
      role: callee.role,
      origin: callee.origin,
      async: callee.async,
      caps: withCap(callee.caps, place, exclusive),
      params: callee.params.filter((other) => other !== param),
      ret: callee.ret,
      retRef: null,
      locals,
      labelCount: callee.labelCount,
      body: block,
    }));
    const fn = program.fns.get(fnId);

    let own = place;
    const { span } = locals.get(param);
    for (const selector of selectors(place)) {
      const { name, ty } = program.fns.get(from).locals.get(selector);
      const local = newLocal(fn, { name, ty, span });
      fn.params.push(local);
      own = withIndex(own, selector, op.read(localPlace(fn, local)));
    }
    const value = lentValue ? rv.use(op.read(own)) : rv.ref(own, exclusive);
    const declaration: MirStmt = { kind: "let", local: param, value, span };
    block.stmts.unshift(declaration);
    this.keep(fn, original.root);

    const body: Body = { fn, block };
    this.effects.add(fn);
    normalise(cx, body, this.effects);
    for (const other of fn.params) if (callee.params.includes(other)) setBinding(fn, other, callee.locals.get(other).binding);
    cx.setLent(fnId, fn.params.filter((other) => cx.isLentValue(id, other)));
    return fn;
  }
}

/** The locals that select an element or an instance, each once. */
export function selectors(place: Place): readonly MirLocalId[] {
  const found = new Set<MirLocalId>();
  forEachOperandInPlace(place, (operand) => void (operand.kind !== "const" && operand.place.base.kind === "local" && found.add(operand.place.base.local)));
  return [...found];
}

function withCap(caps: readonly CapUse[], { base }: Place, exclusive: boolean): CapUse[] {
  return caps.map((use) => ({ cap: use.cap, mode: exclusive && base.kind === "cap" && base.cap === use.cap ? "exclusive" : use.mode }));
}

/** The places differ in the locals that select an element alone, and use one local twice at the same positions. */
function sameShape(a: Place, b: Place): boolean {
  if (a.proj.length !== b.proj.length || a.base.kind !== "cap" || b.base.kind !== "cap" || a.base.cap !== b.base.cap) return false;
  const [left, right] = [selectors(a), selectors(b)];
  const sameOperand = (x: Operand, y: Operand): boolean => {
    if (x.kind === "const" || y.kind === "const") return x.kind === "const" && y.kind === "const" && constsEqual(x.value, y.value);
    return x.place.ty === y.place.ty && positionIn(left, x) === positionIn(right, y);
  };
  return a.proj.every((step, i) => {
    const other = b.proj[i];
    switch (step.kind) {
      case "index":
        return other?.kind === "index" && sameOperand(step.index, other.index);
      case "unit":
        return other?.kind === "unit" && sameOperand(step.instance, other.instance);
      case "field":
      case "variant":
        return other?.kind === step.kind && other.name === step.name;
      case "tupleField":
        return other?.kind === "tupleField" && other.index === step.index;
      case "variantField":
        return other?.kind === "variantField" && other.variant === step.variant && other.field === step.field;
      case "cell":
        return other?.kind === "cell" && other.cell === step.cell;
      case "some":
      case "inner":
        return other?.kind === step.kind;
      default:
        return unreachable(step, "projection");
    }
  });
}

function positionIn(locals: readonly MirLocalId[], operand: Exclude<Operand, { readonly kind: "const" }>): number {
  const { base } = operand.place;
  return base.kind === "local" ? locals.indexOf(base.local) : -1;
}

/** The innermost name in the place, for the name of the function. */
function describe({ program }: OwnershipContext, { proj }: Place): string {
  for (const step of proj.toReversed()) {
    if (step.kind === "field") return step.name;
    if (step.kind === "cell") return program.cells.get(step.cell).name;
  }
  return "unit";
}
