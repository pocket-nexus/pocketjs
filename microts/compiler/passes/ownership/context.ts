// What the parts of the ownership pass share.

import { bug, unreachable } from "../../support/assert.ts";
import type { CapId, FnId, MirLocalId, TyId } from "../../support/ids.ts";
import { OWNED_REPR, TypeFacts } from "../../types/facts.ts";
import type { TypeInterner } from "../../types/interner.ts";
import { isNonData, isPlaceOnly } from "../../types/ty.ts";
import type { Binding, CapMode, MirBlock, MirFn, MirLocal, MirProgram, MirStmt, Place, Projection } from "../../mir/nodes.ts";
import { makePlace, type PlaceEnv } from "../../mir/place.ts";
import { printStmt } from "../../mir/print.ts";
import { sumFieldTypes } from "../../mir/verify-report.ts";
import { Allocations } from "./copy-cost.ts";
import { Work } from "./work.ts";

export const PASS = "ownership";

/** A function with a body: the pass does nothing to an extern function. */
export interface Body {
  readonly fn: MirFn;
  readonly block: MirBlock;
}

const NONE: ReadonlySet<never> = new Set();

export class OwnershipContext {
  readonly work = new Work();
  readonly allocations: Allocations;
  private readonly facts: TypeFacts;
  /** Parameters that hold a value in the source program and are passed by reference in the output. */
  private readonly lentParams = new Map<FnId, Set<MirLocalId>>();
  private readonly present = new WeakSet<MirStmt>();
  /** By function, the locals of its original body that are references to one place after another: see cursors.ts. */
  private readonly cursors = new Map<FnId, ReadonlySet<MirLocalId>>();

  constructor(
    readonly program: MirProgram,
    readonly types: TypeInterner,
  ) {
    this.facts = new TypeFacts(types, OWNED_REPR, { fields: (id) => sumFieldTypes(program, id) });
    this.allocations = new Allocations(types, (ty) => this.copyable(ty));
  }

  copyable(ty: TyId): boolean {
    return !isPlaceOnly(this.types.get(ty)) && this.facts.copy(ty);
  }

  /** `take` can leave a value of the type behind. */
  defaultable(ty: TyId): boolean {
    const kind = this.types.get(ty);
    return !isNonData(kind) && !isPlaceOnly(kind) && this.facts.defaultable(ty);
  }

  env({ locals }: MirFn): PlaceEnv {
    return { interner: this.types, tables: this.program, locals };
  }

  /** The place with the type its projections give it. */
  retype(fn: MirFn, { base, proj }: Place): Place {
    return makePlace(this.env(fn), base, proj);
  }

  setLent(fn: FnId, params: Iterable<MirLocalId>): void {
    this.lentParams.set(fn, new Set(params));
  }

  /** The callee sees the value the argument had when the call began. */
  isLentValue(fn: FnId, param: MirLocalId): boolean {
    return this.lentParams.get(fn)?.has(param) === true;
  }

  /** The declaration names a place that is there for certain, such as the element at the position of a loop. */
  isPresent(declaration: MirStmt): boolean {
    return this.present.has(declaration);
  }

  setPresent(declaration: MirStmt): void {
    this.present.add(declaration);
  }

  setCursors(fn: FnId, locals: ReadonlySet<MirLocalId>): void {
    this.cursors.set(fn, locals);
  }

  cursorsOf(fn: FnId): ReadonlySet<MirLocalId> {
    return this.cursors.get(fn) ?? NONE;
  }

  fail(message: string, fn: MirFn, stmt: MirStmt | null = null): never {
    const where = stmt === null ? "" : ` at \`${firstLine(printStmt(stmt, fn, this.program, this.types))}\``;
    return bug(`${message} in "${fn.name}"${where}`, { pass: PASS });
  }
}

function firstLine(text: string): string {
  const end = text.indexOf("\n");
  return end < 0 ? text : text.slice(0, end);
}

export function bodyOf(fn: MirFn): Body | null {
  return fn.body === null ? null : { fn, block: fn.body };
}

export function newLocal(fn: MirFn, like: Pick<MirLocal, "name" | "ty" | "span"> & { readonly binding?: Binding; readonly mutable?: boolean }): MirLocalId {
  const { name, ty, span, binding = "value", mutable = false } = like;
  return fn.locals.push({ name, ty, span, binding, mutable });
}

export function localPlace(fn: MirFn, local: MirLocalId): Place {
  return { base: { kind: "local", local }, proj: [], ty: fn.locals.get(local).ty };
}

export function setBinding(fn: MirFn, local: MirLocalId, binding: Binding): void {
  fn.locals.get(local).binding = binding;
}

export function capMode(fn: MirFn, cap: CapId): CapMode | null {
  return fn.caps.find((use) => use.cap === cap)?.mode ?? null;
}

/** The local a place starts from when the place is rooted in one. */
export function rootLocal({ base }: Place): MirLocalId | null {
  return base.kind === "local" ? base.local : null;
}

/** A projection that is valid for one case of the value before it. */
export type Downcast = Extract<Projection, { readonly kind: "some" | "variant" | "variantField" }>;

export function isDowncast(step: Projection): step is Downcast {
  switch (step.kind) {
    case "some":
    case "variant":
    case "variantField":
      return true;
    case "field":
    case "tupleField":
    case "index":
    case "inner":
    case "unit":
    case "cell":
      return false;
    default:
      return unreachable(step, "projection");
  }
}

/** Naming the place can stop the program: an element that is not there, a payload of another case. */
export function mayTrap({ proj }: Place): boolean {
  return proj.some((step) => isDowncast(step) || step.kind === "index");
}
