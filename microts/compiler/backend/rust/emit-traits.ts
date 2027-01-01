// The traits the output needs for its own types. An operation asks for a trait of a type;
// the request spreads to the types the implementation or the derive will ask in turn.

import { bug, unreachable } from "../../support/assert.ts";
import type { MirProgram } from "../../mir/nodes.ts";
import type { TyId } from "../../support/ids.ts";
import type { TypeFacts } from "../../types/facts.ts";
import type { TypeInterner } from "../../types/interner.ts";
import type { Ty } from "../../types/ty.ts";

export type RuntimeTrait =
  /** `Clone`, for a type that is not `Copy`. */
  | "clone"
  /** `val::JsEq` */
  | "eq"
  /** `val::JsDefault` */
  | "default"
  /** `text::JsDisplay` */
  | "display"
  /** `canon::Canon` */
  | "canon"
  /** `val::JsEnum`: the literal of a variant. */
  | "enum";

/** The runtime crate implements its traits for tuples up to this length. */
const MAX_TUPLE = 12;

export class TraitNeeds {
  private readonly needed = new Map<RuntimeTrait, Set<TyId>>();

  constructor(
    private readonly program: MirProgram,
    private readonly types: TypeInterner,
    private readonly facts: TypeFacts,
  ) {}

  has(trait: RuntimeTrait, ty: TyId): boolean {
    return this.needed.get(trait)?.has(ty) ?? false;
  }

  need(trait: RuntimeTrait, id: TyId): void {
    if (this.has(trait, id)) return;
    let types = this.needed.get(trait);
    if (types === undefined) this.needed.set(trait, (types = new Set()));
    types.add(id);
    const ty = this.types.get(id);
    if (trait === "clone" && this.facts.copy(id)) return;
    if (ty.kind === "tuple" && ty.elems.length > MAX_TUPLE && trait !== "clone") {
      bug(`the runtime has no "${trait}" for a tuple of ${ty.elems.length} elements`, { pass: "emit-rust" });
    }
    for (const part of this.parts(trait, id, ty)) this.need(trait, part);
  }

  /** The types whose implementation the one of `id` uses. */
  private parts(trait: RuntimeTrait, id: TyId, ty: Ty): readonly TyId[] {
    switch (trait) {
      case "clone":
      case "eq":
        return this.stored(id, ty);
      case "canon":
        return ty.kind === "sum" ? noTrait(trait, ty) : this.stored(id, ty);
      case "default":
        // An empty array and an absent option hold no element; a union starts at its first member.
        if (ty.kind === "array" || ty.kind === "option" || ty.kind === "cap") return [];
        return ty.kind === "union" ? this.stored(id, ty).slice(0, 1) : this.stored(id, ty);
      case "display":
        return ty.kind === "object" || ty.kind === "union" || ty.kind === "sum" ? noTrait(trait, ty) : this.stored(id, ty);
      case "enum":
        return ty.kind === "enum" ? [] : noTrait(trait, ty);
      default:
        return unreachable(trait, "trait");
    }
  }

  private stored(id: TyId, ty: Ty): readonly TyId[] {
    if (ty.kind !== "sum") return this.types.children(id);
    return this.program.types.sums.get(ty.def).variants.flatMap((variant) => variant.fields.map((field) => field.ty));
  }
}

function noTrait(trait: RuntimeTrait, ty: Ty): never {
  return bug(`a value of the kind "${ty.kind}" has no "${trait}"`, { pass: "emit-rust" });
}
