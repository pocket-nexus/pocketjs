// Values at a position whose type is a class.
//
// The methods of a class are called directly, so the value at such a position has to be an
// instance of that class. TypeScript compares classes by their members and lets an instance
// of another class through, and an object literal too.
import type ts from "typescript";
import type { TyId } from "../../support/ids.ts";
import type { UnionDef } from "../../types/defs.ts";
import type { TypeInterner } from "../../types/interner.ts";
import type { FnContext } from "./context.ts";

/** A value of the object type `from` at a position of the class type `to`, which is another type. */
interface Foreign {
  readonly from: TyId;
  readonly to: TyId;
}

/**
 * Reports a conversion that would put a value at the type of a class it is no instance of,
 * also in an element, a property or a result. Returns whether it is one.
 */
export function reportForeign(cx: FnContext, from: TyId, to: TyId, at: ts.Node): boolean {
  const found = new ForeignSearch(cx.types).between(from, to);
  if (found === null) return false;
  const { types, program } = cx;
  const source = types.get(found.from);
  const [given, wanted] = [program.typeText(found.from), program.typeText(found.to)];
  const isInstance = source.kind === "object" && types.isClass(source.shape);
  const isPart = found.from !== from || found.to !== to;
  const notes = given === wanted ? [`${given} is the name of two declarations`] : [];
  if (isPart) notes.push(`the whole value is ${program.typeText(from)}, and the type here is ${program.typeText(to)}`);
  cx.error("MT2016", at, `a value of ${isInstance ? "class" : "type"} ${given} is stored at type ${wanted}`, {
    notes,
    help: isInstance
      ? `use one class for both, or an object type with the fields of ${wanted} that are read here`
      : `make the value with \`new\`, or use an object type with the fields of ${wanted} that are read here`,
  });
  return true;
}

/** The first pair of types, one a class, that keeps a value of one type from being a value of the other. */
class ForeignSearch {
  /** Pairs under comparison: a recursive type meets itself. */
  private readonly seen = new Map<TyId, Set<TyId>>();

  constructor(private readonly types: TypeInterner) {}

  between(from: TyId, to: TyId): Foreign | null {
    if (from === to) return null;
    const targets = this.seen.get(from) ?? new Set();
    if (targets.has(to)) return null;
    this.seen.set(from, targets.add(to));
    const { types } = this;
    const a = types.get(from);
    const b = types.get(to);
    if (b.kind === "option") return this.between(a.kind === "option" ? a.inner : from, b.inner);
    if (a.kind === "option") return this.between(a.inner, to);
    if (a.kind === "object" && b.kind === "object") {
      if (types.isClass(b.shape) && !types.isSameDeclaration(a.shape, b.shape)) return { from, to };
      return this.first(types.shape(b.shape).fields, (field) => {
        const source = types.fieldOf(a.shape, field.name);
        return source === undefined ? null : this.between(source.ty, field.ty);
      });
    }
    if (b.kind === "union") return this.first(a.kind === "union" ? this.members(types.unionDef(a.def)) : [from], (member) => this.member(member, types.unionDef(b.def)));
    if (a.kind === "fn" && b.kind === "fn") {
      // A parameter of the function gets what the caller passes.
      return this.first(a.params, (param, i) => this.between(b.params[i] ?? param, param)) ?? this.between(a.ret, b.ret);
    }
    if (a.kind === "tuple" && b.kind === "tuple") return this.first(b.elems, (elem, i) => this.between(a.elems[i] ?? elem, elem));
    const source = types.elementType(from);
    const target = types.elementType(to);
    return source === undefined || target === undefined ? null : this.between(source, target);
  }

  /** The member of the union that the discriminant of an object selects. */
  private member(from: TyId, union: UnionDef): Foreign | null {
    const { types } = this;
    const tag = types.fieldType(from, union.discriminant);
    return this.first(this.members(union), (to) => (tag !== undefined && types.fieldType(to, union.discriminant) === tag ? this.between(from, to) : null));
  }

  private members(union: UnionDef): readonly TyId[] {
    return union.variants.map(({ shape }) => this.types.object(shape));
  }

  private first<T>(items: readonly T[], find: (item: T, position: number) => Foreign | null): Foreign | null {
    for (const [position, item] of items.entries()) {
      const found = find(item, position);
      if (found !== null) return found;
    }
    return null;
  }
}
