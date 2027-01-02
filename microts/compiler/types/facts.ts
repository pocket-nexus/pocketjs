import { assert, bug, unreachable } from "../support/assert.ts";
import type { ShapeId, SumId, TyId } from "../support/ids.ts";
import type { TypeInterner } from "./interner.ts";
import { isNonData, isPlaceOnly, type Ty } from "./ty.ts";

/** How the strings of one storage location are represented: `String` or `&'static str`. */
export type StrRepr = "owned" | "static";

/**
 * What representation selection decided for object fields. A field is one location for
 * all values of its shape, and the decision covers every string in the field's type that
 * is not inside another object. Before that pass every string is owned.
 */
export interface ReprQuery {
  fieldStr(shape: ShapeId, field: string): StrRepr;
}

export const OWNED_REPR: ReprQuery = { fieldStr: () => "owned" };

/** Gives access to the generated sum types, which the interner knows by id only. */
export interface SumQuery {
  /** The types of all fields of all variants. */
  fields(id: SumId): readonly TyId[];
}

/** A type stored at a location whose strings have the given representation. */
interface Part {
  readonly ty: TyId;
  readonly str: StrRepr;
}

/** A decided answer, or the types that must all have the property. */
type Rule = (ty: Ty, at: Part) => boolean | readonly Part[];

/**
 * A property that holds for a type when it holds for all of its relevant parts, as a
 * least fixpoint: a type that reaches itself through those parts does not have it. An
 * answer found below a type in progress is final, because whatever reaches a cycle
 * also contains it.
 */
class Conjunction {
  private readonly memo = { owned: new Map<TyId, boolean>(), static: new Map<TyId, boolean>() };
  private readonly active = { owned: new Set<TyId>(), static: new Set<TyId>() };

  constructor(
    private readonly types: TypeInterner,
    private readonly rule: Rule,
  ) {}

  holds(at: Part): boolean {
    const memo = this.memo[at.str];
    const active = this.active[at.str];
    const known = memo.get(at.ty);
    if (known !== undefined) return known;
    if (active.has(at.ty)) return false;
    active.add(at.ty);
    try {
      const answer = this.rule(this.types.get(at.ty), at);
      const result = typeof answer === "boolean" ? answer : answer.every((part) => this.holds(part));
      memo.set(at.ty, result);
      return result;
    } finally {
      active.delete(at.ty);
    }
  }

  reset(): void {
    this.memo.owned.clear();
    this.memo.static.clear();
  }
}

/**
 * Derived properties of types. Answers are computed on demand and kept until `reset`.
 * A type parameter has no facts, and the storage of a unit instance has none about a
 * value: asking for one is a CompilerBug. The error type has every permissive fact, so a
 * reported error causes no further ones. The ownership facts take the representation of
 * the strings at the location that holds the value.
 *
 * Without a SumQuery the contents of a sum are unknown: it is not copy, owns heap
 * memory, has no equality, and `recursive` does not see a cycle that runs through it.
 */
export class TypeFacts {
  private readonly equality = new Map<TyId, boolean>();
  private readonly cyclic = new Map<TyId, boolean>();
  private readonly copyable: Conjunction;
  private readonly heapless: Conjunction;
  private readonly withDefault: Conjunction;

  constructor(
    private readonly types: TypeInterner,
    private readonly repr: ReprQuery = OWNED_REPR,
    private readonly sums?: SumQuery,
  ) {
    // A buffer with a capacity is stored inline, but copying it is never implicit.
    this.copyable = new Conjunction(types, (ty, at) => (ty.kind === "cap" ? false : this.ownershipRule(ty, at)));
    this.heapless = new Conjunction(types, (ty, at) => this.ownershipRule(ty, at));
    this.withDefault = new Conjunction(types, (ty) => this.defaultRule(ty));
  }

  /** Copying the bits of a value gives a second valid value. */
  copy(ty: TyId, str: StrRepr = "owned"): boolean {
    return this.copyable.holds({ ty, str });
  }

  /** Dropping a value runs code. Freeing heap memory is the only such code. */
  needsDrop(ty: TyId, str: StrRepr = "owned"): boolean {
    return this.hasHeap(ty, str);
  }

  /** A value may own heap memory, itself or through its parts. */
  hasHeap(ty: TyId, str: StrRepr = "owned"): boolean {
    return !this.heapless.holds({ ty, str });
  }

  /**
   * The type is stored inside itself without an array in between: one edge of the
   * cycle needs a Box. A type that only contains such a type is not recursive.
   */
  recursive(id: TyId): boolean {
    let known = this.cyclic.get(id);
    if (known === undefined) {
      known = this.reachesItselfInline(id);
      this.cyclic.set(id, known);
    }
    return known;
  }

  /**
   * Structural equality can be derived. Recursion does not prevent it. Functions have
   * no equality; an aggregate with a cell, view or task inside has none either. A sum
   * has equality when all its fields have it.
   */
  eq(id: TyId): boolean {
    this.assertData(id, "equality");
    const known = this.equality.get(id);
    if (known !== undefined) return known;
    const parts = this.reachable(id);
    const result = parts.every((part) => !this.blocksEquality(this.types.get(part)));
    // Everything reachable from a type without a blocking part has no blocking part.
    for (const part of result ? parts : [id]) this.equality.set(part, result);
    return result;
  }

  /**
   * A default value exists: zero, false, "", an empty array, undefined. The default of
   * an enum is its first variant; the default of a union is the default of its first. A
   * sum has none: no function, cell or suspension point is a neutral choice.
   */
  defaultable(id: TyId): boolean {
    this.assertData(id, "a default value");
    return this.withDefault.holds({ ty: id, str: "owned" });
  }

  /** A template literal can format the value. */
  display(id: TyId): boolean {
    const ty = this.types.get(id);
    switch (ty.kind) {
      case "error":
      case "bool":
      case "int":
      case "usize":
      case "float":
      case "str":
      case "enum":
        return true;
      case "newtype":
        return this.display(this.types.newtype(ty.def).base);
      case "cap":
        return this.display(ty.inner);
      case "never":
      case "unit":
      case "null":
      case "array":
      case "fixed":
      case "tuple":
      case "option":
      case "object":
      case "union":
      case "fn":
      case "cell":
      case "view":
      case "noderef":
      case "task":
      case "sum":
      case "unitref":
      case "instance":
        return false;
      case "unitdata":
        return noValue();
      case "param":
        return noFacts();
      default:
        return unreachable(ty, "type");
    }
  }

  /** Forgets derived answers, for use after the ReprQuery or a sum in the SumQuery changed. */
  reset(): void {
    this.copyable.reset();
    this.heapless.reset();
    this.withDefault.reset();
    this.equality.clear();
    this.cyclic.clear();
  }

  /**
   * The rule shared by "is plain bits" and "owns no heap memory". The environment of a
   * function, a cell, view content and a task are unknown: each may hold a string.
   */
  private ownershipRule(ty: Ty, { str }: Part): boolean | readonly Part[] {
    switch (ty.kind) {
      case "error":
      case "never":
      case "unit":
      case "null":
      case "bool":
      case "int":
      case "usize":
      case "float":
      case "enum":
      case "noderef":
      case "unitref":
      case "instance":
        return true;
      case "unitdata":
        return noValue();
      case "str":
        return str === "static";
      case "array":
      case "fn":
      case "cell":
      case "view":
      case "task":
        return false;
      case "cap":
      case "newtype":
      case "fixed":
      case "tuple":
      case "option":
      case "union":
        return locatedAt(str, this.inlineParts(ty));
      case "object":
        return this.types.shape(ty.shape).fields.map((f) => ({
          ty: this.types.valueType(f),
          str: this.repr.fieldStr(ty.shape, f.name),
        }));
      case "sum": {
        // A field of a sum is its own location, and the ReprQuery decides no string there.
        const fields = this.sums?.fields(ty.def);
        return fields === undefined ? false : locatedAt("owned", fields);
      }
      case "param":
        return noFacts();
      default:
        return unreachable(ty, "type");
    }
  }

  private defaultRule(ty: Ty): boolean | readonly Part[] {
    switch (ty.kind) {
      case "error":
      case "unit":
      case "null":
      case "bool":
      case "int":
      case "usize":
      case "float":
      case "str":
      case "enum":
      case "array":
      case "cap":
      case "option":
        return true;
      case "never":
      case "fn":
      case "cell":
      case "view":
      case "noderef":
      case "task":
      case "sum":
      case "unitref":
      case "instance":
        return false;
      case "unitdata":
        return noValue();
      case "newtype":
      case "fixed":
      case "tuple":
      case "object":
        return locatedAt("owned", this.inlineParts(ty));
      case "union":
        return locatedAt("owned", this.inlineParts(ty).slice(0, 1));
      case "param":
        return noFacts();
      default:
        return unreachable(ty, "type");
    }
  }

  /** The types whose values are stored inside a value of this type, not behind a pointer. */
  private inlineParts(ty: Ty): readonly TyId[] {
    const t = this.types;
    switch (ty.kind) {
      case "newtype":
        return [t.newtype(ty.def).base];
      case "fixed":
        return [ty.elem];
      case "tuple":
        return ty.elems;
      case "option":
        return [ty.inner];
      case "object":
        return t.shape(ty.shape).fields.map((f) => t.valueType(f));
      case "union":
        return t.unionDef(ty.def).variants.map((v) => t.object(v.shape));
      case "sum":
        return this.sums?.fields(ty.def) ?? [];
      case "cap": {
        const elem = t.elementType(ty.inner);
        return elem === undefined ? [] : [elem];
      }
      case "error":
      case "never":
      case "unit":
      case "null":
      case "bool":
      case "int":
      case "usize":
      case "float":
      case "str":
      case "enum":
      case "array":
      case "fn":
      case "cell":
      case "view":
      case "noderef":
      case "task":
      case "unitref":
      case "instance":
      case "unitdata":
        return [];
      case "param":
        return noFacts();
      default:
        return unreachable(ty, "type");
    }
  }

  private reachesItselfInline(id: TyId): boolean {
    const seen = new Set<TyId>();
    const pending = [id];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      for (const part of this.inlineParts(this.types.get(next))) {
        if (part === id) return true;
        if (seen.has(part)) continue;
        seen.add(part);
        pending.push(part);
      }
    }
    return false;
  }

  /** The type and everything it is built from, each once, through the fields of sums too. */
  private reachable(root: TyId): readonly TyId[] {
    const found = new Set([root]);
    // The iteration visits the entries that are added while it runs.
    for (const id of found) {
      const ty = this.types.get(id);
      const parts = ty.kind === "sum" ? this.inlineParts(ty) : this.types.children(id);
      for (const part of parts) found.add(part);
    }
    return [...found];
  }

  private blocksEquality(ty: Ty): boolean {
    if (ty.kind === "param") return noFacts();
    if (isPlaceOnly(ty)) return noValue();
    if (ty.kind === "sum") return this.sums === undefined;
    return ty.kind === "fn" || isNonData(ty);
  }

  private assertData(id: TyId, what: string): void {
    const ty = this.types.get(id);
    assert(!isNonData(ty), `a type of kind "${ty.kind}" is not data: it has no ${what}`);
  }
}

function locatedAt(str: StrRepr, types: readonly TyId[]): readonly Part[] {
  return types.map((ty) => ({ ty, str }));
}

function noFacts(): never {
  return bug("a type parameter has no facts before instantiation");
}

function noValue(): never {
  return bug("the storage of a unit instance is a place: no value has its type");
}
