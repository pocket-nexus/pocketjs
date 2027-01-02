// Mapped types that change nothing.
//
// Vue gives the value of `ref<T>()` the type `UnwrapRef<T>`, which rebuilds T property by
// property. The result is another ts.Type with the structure of T. It must lower to the
// type of T: a recursive T is identified by its declaration, which the copy does not have,
// and the copy of a branded array or scalar lists the methods of the array or scalar.
import ts from "typescript";
import { hasFlag, type TypeEnv, type TypeForm } from "./types-form.ts";
import { mappedSource } from "./types-internals.ts";

/** The forms as the structure of the types gives them, before `UnchangedCopies` replaces one. */
export type StructureOf = (type: ts.Type) => TypeForm;

export class UnchangedCopies {
  constructor(
    private readonly env: TypeEnv,
    private readonly structureOf: StructureOf,
  ) {}

  /** `S` when `type` is `{ [K in keyof S]: … }` and has the structure of S. */
  sourceOf(type: ts.Type): ts.Type | undefined {
    const source = mappedSource(type, this.env.checker);
    return source !== undefined && this.isCopy(type, source, []) ? source : undefined;
  }

  /**
   * `assumed` holds the pairs under comparison: a pair met again inside itself is equal
   * unless another part of it differs.
   */
  private isCopy(type: ts.Type, source: ts.Type, assumed: (readonly [ts.Type, ts.Type])[]): boolean {
    if (assumed.some(([a, b]) => a === type && b === source)) return true;
    const depth = assumed.length;
    assumed.push([type, source]);
    const equal = source.isIntersection() && this.isBranded(source)
      ? this.isCopyOfBranded(type, source, assumed)
      : this.haveEqualFields(type, source, assumed);
    // A failed comparison proves nothing about the pairs it assumed.
    if (!equal) assumed.length = depth;
    return equal;
  }

  private isBranded(source: ts.IntersectionType): boolean {
    const { kind } = this.structureOf(source);
    return kind === "leaf" || kind === "number" || kind === "newtype" || kind === "cap";
  }

  private isCopyOfBranded(type: ts.Type, source: ts.IntersectionType, assumed: (readonly [ts.Type, ts.Type])[]): boolean {
    const { checker } = this.env;
    // TypeScript maps a primitive type to itself. A brand makes the type an intersection,
    // which it maps property by property.
    const scalars = [checker.getStringType(), checker.getNumberType(), checker.getBooleanType()];
    if (scalars.some((scalar) => checker.isTypeAssignableTo(source, scalar))) return true;
    if (!source.types.some((part) => checker.isArrayType(part))) return false;
    const elem = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
    const sourceElem = checker.getIndexTypeOfType(source, ts.IndexKind.Number);
    return elem !== undefined && sourceElem !== undefined && this.areEqual(elem, sourceElem, assumed);
  }

  private haveEqualFields(type: ts.Type, source: ts.Type, assumed: (readonly [ts.Type, ts.Type])[]): boolean {
    const form = this.structureOf(type);
    const original = this.structureOf(source);
    if (form.kind !== "object" || original.kind !== "object" || form.fields.length !== original.fields.length) return false;
    const fields = new Map(original.fields.map((field) => [field.name, field]));
    return form.fields.every((field) => {
      const other = fields.get(field.name);
      return (
        other !== undefined &&
        field.optional === other.optional &&
        field.readonly === other.readonly &&
        this.areEqual(field.type, other.type, assumed)
      );
    });
  }

  /** Object types other than a copy and its source are equal only when they are one ts.Type. */
  private areEqual(a: ts.Type, b: ts.Type, assumed: (readonly [ts.Type, ts.Type])[]): boolean {
    if (a === b) return true;
    if (mappedSource(a, this.env.checker) === b) return this.isCopy(a, b, assumed);
    if (a.isUnion() && b.isUnion()) return this.haveEqualMembers(a, b, assumed);
    if (hasFlag(a, ts.TypeFlags.UnionOrIntersection) || hasFlag(b, ts.TypeFlags.UnionOrIntersection)) return false;
    const form = this.structureOf(a);
    const other = this.structureOf(b);
    if (form.kind === "array" && other.kind === "array") return this.areEqual(form.elem, other.elem, assumed);
    if (form.kind === "tuple" && other.kind === "tuple") {
      return (
        form.elems.length === other.elems.length &&
        form.elems.every((elem, position) => {
          const elemOfOther = other.elems[position];
          return elemOfOther !== undefined && this.areEqual(elem, elemOfOther, assumed);
        })
      );
    }
    return false;
  }

  private haveEqualMembers(a: ts.UnionType, b: ts.UnionType, assumed: (readonly [ts.Type, ts.Type])[]): boolean {
    return (
      a.types.length === b.types.length &&
      a.types.every((member) => b.types.some((other) => this.areEqual(member, other, assumed))) &&
      b.types.every((other) => a.types.some((member) => this.areEqual(member, other, assumed)))
    );
  }
}
