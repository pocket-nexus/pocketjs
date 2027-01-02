/**
 * A function for the parts of a parameter it uses. A method that changes an element of its
 * own object is called with the object and with the element, `this.step(this.items[i])`,
 * which Rust does not lend together. When the function reaches the object in other fields
 * alone, the specialised function receives those fields in place of the object: by value
 * where the field is a bitwise copy that is only read, else as a reference.
 *
 * A part is a path of fields. What is inside an array or a payload counts as the whole of
 * it. A function that hands the object on needs what its callee needs, so the callee is
 * specialised as well. A type contains itself only inside an array or an option, so the
 * paths are finite, and so are the functions.
 */

import type { FnId, MirLocalId, TyId } from "../../support/ids.ts";
import { op, rv } from "../../mir/construct.ts";
import { containsPlace } from "../../mir/dataflow-places.ts";
import type { MirFn, MirStmt, Operand, Place, Projection } from "../../mir/nodes.ts";
import { forEachStmt, mapPlaces, rvalueOf } from "../../mir/visit.ts";
import { accessesOf } from "./access.ts";
import { Aliases } from "./alias.ts";
import { type Body, bodyOf, localPlace, newLocal, type OwnershipContext } from "./context.ts";
import { Edits, statements, Substitution } from "./edit.ts";
import type { Copy, Specialiser } from "./specialise.ts";

/** A part of a parameter, in terms of the parameter. */
export interface ParamPart {
  readonly place: Place;
  /** The function writes it. */
  readonly exclusive: boolean;
}

/** A parameter that goes, and the parts that stand in its place. */
export interface SplitParam {
  readonly param: number;
  readonly parts: readonly ParamPart[];
}

interface Projected {
  readonly callee: FnId;
  /** In the order of the parameters. */
  readonly split: readonly SplitParam[];
  readonly fn: FnId;
}

/** A parameter of a copy that goes, while the copy is edited. */
interface Whole {
  readonly local: MirLocalId;
  readonly parts: readonly ParamPart[];
  /** In the order of `parts`. */
  readonly locals: readonly MirLocalId[];
}

interface Visit {
  readonly fn: FnId;
  readonly param: number;
  readonly prefix: readonly Projection[];
}

/** What a function does to one place in a parameter. */
interface Touch {
  /** A path of fields. What is inside an array or a payload counts as the whole of it. */
  readonly path: readonly Projection[];
  readonly exclusive: boolean;
  /** The whole place at the path gets another value. */
  readonly stores: boolean;
  /** Of the place that is used, which can be inside the one at the path. */
  readonly ty: TyId;
}

interface Touches {
  readonly uses: readonly Touch[];
  /** Paths to what the function lends on to a parameter for writing. What the other function does there is among `uses`. */
  readonly lentForWriting: readonly (readonly Projection[])[];
}

export class Projector {
  private readonly made: Projected[] = [];
  /** By function and parameter. The form of a function the answers are about does not change. */
  private readonly touched = new Map<FnId, Map<number, Touches>>();

  constructor(
    private readonly cx: OwnershipContext,
    private readonly specialiser: Specialiser,
  ) {}

  /** The parts the function uses, none inside another. Null when it uses the parameter as a whole. */
  parts(callee: FnId, param: number): readonly ParamPart[] | null {
    const { cx } = this;
    const fn = cx.program.fns.get(callee);
    const local = fn.params[param];
    const { uses, lentForWriting } = this.touches(callee, param);
    if (local === undefined || uses.some(({ path }) => path.length === 0)) return null;
    const root = localPlace(fn, local);
    return outermost(uses.map(({ path, exclusive }) => ({ place: { ...root, proj: [...path] }, exclusive }))).map(({ place, exclusive }) => ({
      place: cx.retype(fn, place),
      // A parameter for writing takes a reference for writing, also where the function only reads it.
      exclusive: exclusive || lentForWriting.some((path) => samePath(place.proj, path.slice(0, place.proj.length))),
    }));
  }

  /**
   * The function stores a value that is no bitwise copy through one of the parameters, in a
   * place it uses through the other one if the two arguments are one object. `below` are the
   * steps from that object to each argument.
   */
  storesInOther(callee: FnId, params: readonly [number, number], below: readonly [readonly Projection[], readonly Projection[]]): boolean {
    if (below.some((steps) => fieldsOf(steps).length < steps.length)) return false;
    const [ours, theirs] = params.map((param, i) => this.touches(callee, param).uses.map((touch) => ({ ...touch, path: [...(below[i] ?? []), ...touch.path] })));
    if (ours === undefined || theirs === undefined) return false;
    const meet = (stored: readonly Touch[], used: readonly Touch[]) =>
      stored.some((x) => x.stores && !this.cx.copyable(x.ty) && used.some((y) => samePath(x.path, y.path.slice(0, x.path.length))));
    return meet(ours, theirs) || meet(theirs, ours);
  }

  private touches(callee: FnId, param: number): Touches {
    let known = this.touched.get(callee);
    if (known === undefined) this.touched.set(callee, (known = new Map()));
    let touches = known.get(param);
    if (touches === undefined) known.set(param, (touches = this.findTouches(callee, param)));
    return touches;
  }

  private findTouches(callee: FnId, param: number): Touches {
    const uses: Touch[] = [];
    const lentForWriting: (readonly Projection[])[] = [];
    const seen: Visit[] = [];
    /** False: what the function does is not known. */
    const visit = (at: Visit): boolean => {
      if (seen.some((other) => other.fn === at.fn && other.param === at.param && samePath(other.prefix, at.prefix))) return true;
      seen.push(at);
      const body = this.specialiser.original(at.fn);
      const own = body?.fn.params[at.param];
      if (body === null || own === undefined) return false;
      this.cx.work.count(1);
      const aliases = new Aliases(this.cx, body);
      for (const stmt of statements(body.block)) {
        for (const { storage, effect, exclusive, creates, lentTo } of accessesOf(this.cx, body, aliases, stmt)) {
          const { base, proj } = storage.place;
          if (base.kind !== "local" || base.local !== own) continue;
          const fields = fieldsOf(proj);
          const isPath = fields.length === proj.length;
          // The uses of the reference count, unless making it can trap.
          if (stmt.kind === "let" && creates.length > 0 && isPath) continue;
          const path = [...at.prefix, ...fields];
          if (lentTo !== null && isPath && visit({ fn: lentTo.callee, param: lentTo.param, prefix: path })) {
            if (this.isForWriting(lentTo.callee, lentTo.param)) lentForWriting.push(path);
            continue;
          }
          uses.push({ path, exclusive, stores: isPath && effect === "write", ty: storage.place.ty });
        }
      }
      return true;
    };
    if (!visit({ fn: callee, param, prefix: [] })) uses.push({ path: [], exclusive: true, stores: false, ty: this.cx.types.unit });
    return { uses, lentForWriting };
  }

  private isForWriting(callee: FnId, param: number): boolean {
    const { locals, params } = this.cx.program.fns.get(callee);
    const local = params[param];
    return local !== undefined && locals.get(local).binding === "mut";
  }

  /** The specialised function. Its parameters for the parts stand where the parameter was, in the order of `parts`. */
  request(callee: FnId, param: number, from: FnId): Projected | null {
    const copies: Copy[] = [];
    const result = this.make(callee, [param], from, copies);
    this.specialiser.finish(copies);
    return result;
  }

  /**
   * Adds the function and the ones it needs to `copies`. They are known before their bodies
   * are edited, so a function can need itself. All parameters one call needs split are split
   * in one function: nothing is known about a copy before it is finished.
   */
  private make(callee: FnId, params: readonly number[], from: FnId, copies: Copy[]): Projected | null {
    const known = this.made.find((other) => other.callee === callee && other.split.length === params.length && other.split.every(({ param }, i) => param === params[i]));
    if (known !== undefined) return known;
    const split = params.flatMap((param): SplitParam[] => {
      const parts = this.parts(callee, param);
      return parts === null ? [] : [{ param, parts }];
    });
    if (split.length < params.length) return null;
    const { cx } = this;
    const fn = this.specialiser.copy(callee, "parts", from);
    const projected: Projected = { callee, split, fn: fn.id };
    this.made.push(projected);
    copies.push({ fn, callee });
    const body = bodyOf(fn);
    if (body === null) return cx.fail("a function without a body can not be specialised for the parts of a parameter", fn);

    const wholes = split.map(({ param, parts }): Whole => {
      const local = fn.params[param] ?? cx.fail("a function without the parameter can not be specialised for its parts", fn);
      const { span, name } = fn.locals.get(local);
      const locals = parts.map(({ place, exclusive }) =>
        newLocal(fn, { name: lastName(place) ?? name, ty: place.ty, span, binding: exclusive ? "mut" : cx.copyable(place.ty) ? "value" : "ref" }),
      );
      return { local, parts, locals };
    });
    this.nameParts(body, wholes);
    for (const stmt of statements(body.block)) this.passParts(body, stmt, wholes, copies);
    forEachStmt(body.block, (stmt) =>
      mapPlaces(stmt, fn, (place) => {
        const whole = wholeOf(place, wholes);
        if (whole === undefined) return place;
        const at = whole.parts.findIndex((part) => containsPlace(part.place, place));
        const [part, local] = [whole.parts[at], whole.locals[at]];
        if (part === undefined || local === undefined) return cx.fail("a use of a parameter is in none of its parts", fn, stmt);
        return { base: { kind: "local", local }, proj: place.proj.slice(part.place.proj.length), ty: place.ty };
      }),
    );
    fn.params = fn.params.flatMap((param) => wholes.find(({ local }) => local === param)?.locals ?? [param]);
    const original = cx.program.fns.get(callee);
    const lent = wholes.filter(({ local }) => cx.isLentValue(callee, local) || original.locals.get(local).binding === "value").flatMap(({ locals }) => locals);
    if (lent.length > 0) cx.setLent(fn.id, lent.filter((local) => fn.locals.get(local).binding === "ref"));
    return projected;
  }

  /** A reference to something around the parts is a path of fields: each use names the path itself. */
  private nameParts({ fn, block }: Body, wholes: readonly Whole[]): void {
    const names = new Substitution();
    const edits = new Edits();
    for (const stmt of statements(block)) {
      if (stmt.kind !== "let" || stmt.value?.kind !== "ref") continue;
      const place = names.of(stmt.value.place);
      if (isCovered(place, wholes)) continue;
      names.add(stmt.local, place);
      edits.replace(stmt, []);
    }
    edits.apply(block);
    names.apply(fn, block);
  }

  private passParts({ fn }: Body, stmt: MirStmt, wholes: readonly Whole[], copies: Copy[]): void {
    const value = rvalueOf(stmt);
    if (value?.kind !== "call" || (stmt.kind !== "let" && stmt.kind !== "assign" && stmt.kind !== "eval")) return;
    const needed = value.args.flatMap((arg, at) => (arg.kind !== "const" && !isCovered(arg.place, wholes) ? [at] : []));
    if (needed.length === 0) return;
    const projected = this.make(value.fn, needed, fn.id, copies) ?? this.cx.fail("a parameter has parts that its callee does not have", fn, stmt);
    stmt.value = rv.call(projected.fn, withParts(value.args, projected.split));
  }
}

/** The arguments of the specialised function: the parts of each argument that is split in its place. */
export function withParts(args: readonly Operand[], split: readonly SplitParam[]): readonly Operand[] {
  return args.flatMap((arg, at) => {
    const parts = split.find(({ param }) => param === at)?.parts;
    return parts === undefined || arg.kind === "const" ? [arg] : parts.map((part) => op.read(partOf(arg.place, part)));
  });
}

/** The part of an argument, as the caller names it. */
export function partOf({ base, proj }: Place, part: ParamPart): Place {
  return { base, proj: [...proj, ...part.place.proj], ty: part.place.ty };
}

function wholeOf({ base }: Place, wholes: readonly Whole[]): Whole | undefined {
  return base.kind === "local" ? wholes.find(({ local }) => local === base.local) : undefined;
}

/** The place keeps a name when the parameters go. */
function isCovered(place: Place, wholes: readonly Whole[]): boolean {
  return wholeOf(place, wholes)?.parts.some((part) => containsPlace(part.place, place)) !== false;
}

/** The steps up to the first one that is no field. Rust tells fields apart, and nothing else. */
function fieldsOf(proj: readonly Projection[]): readonly Projection[] {
  const end = proj.findIndex(({ kind }) => kind !== "field" && kind !== "tupleField");
  return end < 0 ? proj : proj.slice(0, end);
}

function samePath(a: readonly Projection[], b: readonly Projection[]): boolean {
  return a.length === b.length && a.every((step, i) => sameField(step, b[i]));
}

function sameField(a: Projection, b: Projection | undefined): boolean {
  if (a.kind === "field") return b?.kind === "field" && a.name === b.name;
  return a.kind === "tupleField" && b?.kind === "tupleField" && a.index === b.index;
}

/** Without the parts inside another one, which is written where one of them is. */
function outermost(parts: readonly ParamPart[]): readonly ParamPart[] {
  const kept: { readonly place: Place; exclusive: boolean }[] = [];
  for (const { place, exclusive } of parts.toSorted((a, b) => a.place.proj.length - b.place.proj.length)) {
    const around = kept.find((other) => containsPlace(other.place, place));
    if (around === undefined) kept.push({ place, exclusive });
    else around.exclusive ||= exclusive;
  }
  return kept;
}

function lastName({ proj }: Place): string | null {
  const last = proj.at(-1);
  return last?.kind === "field" ? last.name : null;
}
