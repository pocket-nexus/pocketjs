// Facts about mapped types and their properties that TypeScript keeps in fields its public
// API does not declare. tests/microts/frontend/types-objects.test.ts fails when they move.
import ts from "typescript";

/** ts.CheckFlags.Readonly */
const CHECK_FLAG_READONLY = 1 << 3;

interface TransientLinks {
  readonly links?: { readonly checkFlags?: number; readonly nameType?: ts.Type };
}

interface MappedParts {
  readonly constraintType?: ts.Type;
  readonly modifiersType?: ts.Type;
}

/** What the checker itself tests before it rejects an assignment to a property. */
export function isReadonlyProperty(property: ts.Symbol): boolean {
  // A mapped type decides the modifier of the properties it makes: `Readonly<T>` sets it
  // on a symbol whose declaration has none, and such a symbol has no valueDeclaration.
  const flags = (property as ts.Symbol & TransientLinks).links?.checkFlags ?? 0;
  if ((flags & CHECK_FLAG_READONLY) !== 0) return true;
  const { valueDeclaration } = property;
  if ((property.flags & ts.SymbolFlags.Accessor) !== 0) return (property.flags & ts.SymbolFlags.SetAccessor) === 0;
  return (
    valueDeclaration !== undefined && (ts.getCombinedModifierFlags(valueDeclaration) & ts.ModifierFlags.Readonly) !== 0
  );
}

/** Whether the key of a property is a symbol, also for one without a declaration, as in `Record<typeof key, T>`. */
export function isSymbolKeyed(property: ts.Symbol): boolean {
  const key = (property as ts.Symbol & TransientLinks).links?.nameType;
  return key !== undefined && (key.flags & ts.TypeFlags.ESSymbolLike) !== 0;
}

/** The instance of `S` in a type `{ [K in keyof S]: … }` that keeps the names of the properties. */
export function mappedSource(type: ts.Type, checker: ts.TypeChecker): ts.Type | undefined {
  if ((type.flags & ts.TypeFlags.Object) === 0) return undefined;
  // The flag test above establishes ObjectType.
  if (((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped) === 0) return undefined;
  const node = type.getSymbol()?.declarations?.[0];
  if (node === undefined || !ts.isMappedTypeNode(node) || node.nameType !== undefined) return undefined;
  const { constraint } = node.typeParameter;
  if (constraint === undefined || !ts.isTypeOperatorNode(constraint)) return undefined;
  // Resolving the properties computes the source.
  checker.getPropertiesOfType(type);
  return (type as ts.Type & MappedParts).modifiersType;
}

/** Where a mapped type over a union takes its keys from. */
export interface KeySource {
  /** The object a `{ [K in Keys]: … }` with `Keys extends keyof S` takes the properties of. */
  readonly object: ts.Type | null;
}

/** Null for a type that is no mapped type, and for one over `keyof S`, whose properties have the order of S. */
export function keySourceOf(type: ts.Type): KeySource | null {
  if ((type.flags & ts.TypeFlags.Object) === 0) return null;
  // The flag test above establishes ObjectType.
  if (((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped) === 0) return null;
  const node = type.getSymbol()?.declarations?.[0];
  if (node === undefined || !ts.isMappedTypeNode(node)) return null;
  const { constraint } = node.typeParameter;
  if (constraint !== undefined && ts.isTypeOperatorNode(constraint)) return null;
  const source = (type as ts.Type & MappedParts).modifiersType;
  const hasSource = source !== undefined && (source.flags & ts.TypeFlags.Unknown) === 0 && node.nameType === undefined;
  return { object: hasSource ? source : null };
}

/** Whether the keys of a mapped type still depend on a type parameter, as in `Partial<T>`. */
export function hasUnresolvedKeys(type: ts.Type, checker: ts.TypeChecker): boolean {
  if ((type.flags & ts.TypeFlags.Object) === 0) return false;
  // The flag test above establishes ObjectType.
  if (((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped) === 0) return false;
  // Resolving the properties computes the constraint.
  checker.getPropertiesOfType(type);
  const keys = (type as ts.Type & MappedParts).constraintType;
  if (keys === undefined) return false;
  const members = keys.isUnion() ? keys.types : [keys];
  return members.some((member) => (member.flags & ts.TypeFlags.Instantiable) !== 0);
}
