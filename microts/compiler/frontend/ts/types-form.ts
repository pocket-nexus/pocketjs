// The form of a TypeScript type: its constructor in the type universe with the parts
// still TypeScript types. Every walk over types (lowering, the recursion query) reads
// forms, so the two cannot disagree about what a type contains.
import ts from "typescript";
import type { DiagCode } from "../../support/codes.ts";
import type { TyId } from "../../support/ids.ts";
import type { TsProgram } from "../../syntax/program.ts";
import type { WellKnownSymbols } from "../../syntax/wellknown.ts";
import type { TypeInterner } from "../../types/interner.ts";
import type { LiteralValue, ShapeDeclKind } from "../../types/keys.ts";
import type { Absence, CellAccess, CellFlavor } from "../../types/ty.ts";

export interface TypeEnv {
  readonly program: TsProgram;
  readonly checker: ts.TypeChecker;
  readonly known: WellKnownSymbols;
  readonly types: TypeInterner;
}

/** Why a type has no representation. The position is added where the type is used. */
export interface Problem {
  readonly code: DiagCode;
  /** The offending type, which can be a part of the type that was lowered. */
  readonly type: ts.Type;
  readonly message: string;
  readonly labels?: readonly { readonly node: ts.Node; readonly message: string }[];
  readonly help?: string;
  /** The declaration with the problem, for one report at the first use. Without it the type is reported where each variable or property has it. */
  readonly declaration?: ts.Node;
}

export type TypeForm =
  /** A type without parts. */
  | { readonly kind: "leaf"; readonly ty: TyId }
  /** `number` without a brand. */
  | { readonly kind: "number" }
  | { readonly kind: "param"; readonly symbol: ts.Symbol }
  /** Another type with the same values, such as `T` for `T & {}`. */
  | { readonly kind: "same"; readonly as: ts.Type }
  | { readonly kind: "array"; readonly elem: ts.Type }
  | { readonly kind: "tuple"; readonly elems: readonly ts.Type[] }
  /** `inner` beside the absent values. */
  | { readonly kind: "option"; readonly inner: ts.Type; readonly absences: readonly Absence[] }
  /** Literal types. The values are in no particular order. */
  | { readonly kind: "enum"; readonly values: readonly LiteralValue[]; readonly name: string | null }
  | { readonly kind: "newtype"; readonly name: string; readonly base: ts.Type; readonly baseNode: ts.Node | null }
  | { readonly kind: "cap"; readonly inner: ts.Type | "string"; readonly capacity: number }
  | FnForm
  | { readonly kind: "cell"; readonly inner: ts.Type; readonly access: CellAccess; readonly flavor: CellFlavor }
  | { readonly kind: "task"; readonly result: ts.Type }
  | ObjectForm
  /** `members`: those of the type that have a value. */
  | { readonly kind: "union"; readonly type: ts.UnionType; readonly members: readonly ts.Type[]; readonly name: string | null }
  | { readonly kind: "problem"; readonly problem: Problem };

export interface FnForm {
  readonly kind: "fn";
  readonly params: readonly ParamForm[];
  /** The awaited type when `async`. */
  readonly ret: ts.Type;
  readonly async: boolean;
}

export interface ParamForm {
  readonly type: ts.Type;
  /** The caller may pass `undefined` although `type` does not contain it: the parameter has a default. */
  readonly defaulted: boolean;
  /** `type` is the element type of an array that takes every further argument. */
  readonly rest: boolean;
}

export interface ObjectForm {
  readonly kind: "object";
  /** In declaration order. */
  readonly fields: readonly FieldForm[];
  /** The name of the alias, interface or class. Null for an instance of a generic one. */
  readonly name: string | null;
  /** What gives the type its identity when it is nominal: a class, or recursive. Null for an anonymous type. */
  readonly decl: ObjectDecl | null;
}

export interface FieldForm {
  readonly name: string;
  readonly type: ts.Type;
  readonly optional: boolean;
  readonly readonly: boolean;
  /** The property in the source. Null for a property the checker made, as in `Record<"a", T>`. */
  readonly declaration: ts.Declaration | null;
  /**
   * The node that declares the type of this field. Null when the type was inferred, or when
   * it comes from a type argument: then the place that wrote the argument is responsible
   * for it.
   */
  readonly owner: ts.Node | null;
  /** The annotation, when it denotes `type`. It can name an alias that the type does not know. */
  readonly annotation: ts.TypeNode | undefined;
}

export interface ObjectDecl {
  readonly kind: ShapeDeclKind;
  /** The interface, class or alias; for an object type written as a member of a union alias, that literal. */
  readonly symbol: ts.Symbol;
  readonly name: string;
  readonly node: ts.Declaration;
  /** Null when only the instance of the union alias that contains the type knows them. */
  readonly args: readonly ts.Type[] | null;
  /** The union alias of a member, else null. */
  readonly union: ts.Symbol | null;
}

export function problem(
  code: DiagCode,
  type: ts.Type,
  message: string,
  extra: Pick<Problem, "labels" | "help" | "declaration"> = {},
): Extract<TypeForm, { readonly kind: "problem" }> {
  return { kind: "problem", problem: { code, type, message, ...extra } };
}

/** The type as the checker prints it, for messages about types that have no TyId. */
export function typeText(type: ts.Type, { checker }: TypeEnv): string {
  return `\`${checker.typeToString(type)}\``;
}

export function hasFlag(type: ts.Type, flags: ts.TypeFlags): boolean {
  return (type.flags & flags) !== 0;
}

/** Zero for a type that is not an object type. */
export function objectFlagsOf(type: ts.Type): ts.ObjectFlags {
  // The flag test establishes ObjectType.
  return hasFlag(type, ts.TypeFlags.Object) ? (type as ts.ObjectType).objectFlags : 0;
}

export function isReference(type: ts.Type): type is ts.TypeReference {
  return (objectFlagsOf(type) & ts.ObjectFlags.Reference) !== 0;
}

/** The symbol of the interface or class the type is an instance of. */
export function declaredObjectSymbol(type: ts.Type): ts.Symbol | undefined {
  const target = isReference(type) ? type.target : type;
  return (objectFlagsOf(target) & ts.ObjectFlags.ClassOrInterface) !== 0 ? type.getSymbol() : undefined;
}

/** Whether the type is an interface or class of TypeScript's own library files. */
export function isLibraryObject(type: ts.Type, { program }: TypeEnv): boolean {
  const symbol = declaredObjectSymbol(type);
  return symbol?.declarations?.some((node) => program.program.isSourceFileDefaultLibrary(node.getSourceFile())) === true;
}

/** Equality up to the absent values, of which an optional position adds `undefined`. */
export function samePresentType(a: ts.Type, b: ts.Type, checker: ts.TypeChecker): boolean {
  return a === b || checker.getNonNullableType(a) === checker.getNonNullableType(b);
}
