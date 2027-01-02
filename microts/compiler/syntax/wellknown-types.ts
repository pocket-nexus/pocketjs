// Recognition of well-known types in the types the checker reports.
//
// The checker keeps the alias a type was written with only while it passes the type
// around unchanged. Three cases lose it: a user alias of a generic type takes its place,
// an operation such as NonNullable rebuilds the type, and a union absorbs its members.
// The structure then identifies the type by the declarations it is built from.
import ts from "typescript";
import {
  aliasDeclarationOf,
  aliasedReference,
  enclosingAlias,
  referencedSymbol,
  type EnclosingAlias,
} from "./ts-util.ts";
import { describesType } from "./wellknown-modules.ts";
import type { WellKnown } from "./wellknown.ts";

export interface Brand {
  /** The type without its brand: `string` for StyleClass, `T` for Cap<T, N>. */
  readonly base: ts.Type;
  /** The type of the brand property: `N` for Cap<T, N>. */
  readonly payload: ts.Type;
}

export interface TypeMatch {
  readonly wellKnown: WellKnown;
  /**
   * The type arguments of the well-known type. Absent when it has none and when the
   * checker no longer knows them; a branded type still has its `brand`.
   */
  readonly args?: readonly ts.Type[];
  /** Present when the type is an intersection with a phantom brand property. */
  readonly brand?: Brand;
}

export interface TypeIndex {
  readonly checker: ts.TypeChecker;
  readonly symbols: ReadonlyMap<ts.Symbol, WellKnown>;
  /** The well-known aliases of unions, with their `presentMembers`. */
  readonly unions: readonly { readonly members: ReadonlySet<ts.Type>; readonly wellKnown: WellKnown }[];
}

export function matchType(type: ts.Type, index: TypeIndex): TypeMatch | undefined {
  const named = matchAlias(type, index) ?? matchDeclaration(type, index);
  if (type.isIntersection()) {
    const branded = matchBrand(type, index);
    // A user alias can name an intersection that adds to a well-known type, so the alias
    // is followed only to a reference and the structure decides otherwise.
    if (branded === undefined) return named;
    return named?.args === undefined ? branded : { ...branded, args: named.args };
  }
  if (named !== undefined) return named;
  return type.isUnion() ? matchUnion(type, index) : undefined;
}

/** By the alias of the type, following user aliases whose body is a reference. */
function matchAlias(type: ts.Type, index: TypeIndex): TypeMatch | undefined {
  let symbol = type.aliasSymbol;
  let args = type.aliasTypeArguments;
  for (const seen = new Set<ts.Symbol>(); symbol !== undefined && !seen.has(symbol); ) {
    seen.add(symbol);
    const wellKnown = typeMeaning(symbol, index);
    if (wellKnown !== undefined) return { wellKnown, ...(args !== undefined ? { args } : {}) };
    const reference = aliasedReference(symbol);
    if (reference === undefined) return undefined;
    args = argumentsOfReference(reference, symbol, args, index.checker);
    symbol = referencedSymbol(reference, index.checker);
  }
  return undefined;
}

/**
 * The arguments written in the body of `alias`, with the alias's own parameters replaced.
 * Undefined when a parameter occurs inside a larger argument.
 */
function argumentsOfReference(
  reference: ts.TypeReferenceNode,
  alias: ts.Symbol,
  aliasArgs: readonly ts.Type[] | undefined,
  checker: ts.TypeChecker,
): readonly ts.Type[] | undefined {
  if (reference.typeArguments === undefined) return undefined;
  const parameters = aliasDeclarationOf(alias)?.typeParameters ?? [];
  const written = reference.typeArguments.map((node) => checker.getTypeFromTypeNode(node));
  if (parameters.length === 0) return written;
  const parameterTypes = parameters.map((node) => checker.getTypeAtLocation(node));
  const out: ts.Type[] = [];
  for (const [position, type] of written.entries()) {
    const replaced = aliasArgs?.[parameterTypes.indexOf(type)];
    const node = reference.typeArguments[position];
    if (replaced === undefined && (node === undefined || mentions(node, parameters, checker))) return undefined;
    out.push(replaced ?? type);
  }
  return out;
}

function mentions(
  node: ts.Node,
  parameters: readonly ts.TypeParameterDeclaration[],
  checker: ts.TypeChecker,
): boolean {
  if (ts.isIdentifier(node)) {
    const symbol = checker.getSymbolAtLocation(node);
    return parameters.some((parameter) => symbol?.declarations?.includes(parameter) === true);
  }
  return ts.forEachChild(node, (child) => mentions(child, parameters, checker)) === true;
}

/** By the interface of the type, or by the alias its literal is written in. */
function matchDeclaration(type: ts.Type, index: TypeIndex): TypeMatch | undefined {
  const symbol = type.getSymbol();
  if (symbol === undefined) return undefined;
  const direct = typeMeaning(symbol, index);
  if (direct !== undefined) {
    const args = isReference(type) ? index.checker.getTypeArguments(type) : undefined;
    return { wellKnown: direct, ...(args !== undefined && args.length > 0 ? { args } : {}) };
  }
  // A brand alone, without the type it brands, is not the branded type.
  const literal = meaningOfLiteral(symbol, "body", index);
  return literal === undefined ? undefined : { wellKnown: literal };
}

/**
 * By the brand properties of an intersection. All members except one must be brands of
 * well-known aliases: an `i32` with a user brand is a different type and does not match.
 */
function matchBrand(type: ts.IntersectionType, index: TypeIndex): TypeMatch | undefined {
  const rest: ts.Type[] = [];
  const brands: { readonly member: ts.Type; readonly wellKnown: WellKnown }[] = [];
  for (const member of type.types) {
    const symbol = member.getSymbol();
    const wellKnown = symbol === undefined ? undefined : meaningOfLiteral(symbol, "member", index);
    if (wellKnown === undefined || member.getProperties().length !== 1) rest.push(member);
    else brands.push({ member, wellKnown });
  }
  const base = rest[0];
  if (base === undefined || rest.length > 1) return undefined;
  // A unit is a branded number type: Px has the brands of f32 and its own. Two number
  // brands are an intersection of two number types, such as i32 & Px.
  const outer = brands.filter(({ wellKnown }) => wellKnown.kind !== "numeric");
  if (brands.length - outer.length > 1) return undefined;
  const [brand, second] = outer.length > 0 ? outer : brands;
  const property = brand?.member.getProperties()[0];
  if (brand === undefined || second !== undefined || property === undefined) return undefined;
  const payload = index.checker.getNonNullableType(index.checker.getTypeOfSymbol(property));
  return { wellKnown: brand.wellKnown, brand: { base, payload } };
}

/** By the member set, compared after both sides went through `presentMembers`. */
function matchUnion(type: ts.UnionType, index: TypeIndex): TypeMatch | undefined {
  const members = presentMembers(type, index.checker);
  for (const union of index.unions) {
    if (members.size === union.members.size && [...members].every((member) => union.members.has(member))) {
      return { wellKnown: union.wellKnown };
    }
  }
  return undefined;
}

/**
 * The members of a union without `undefined` and `null`, which an optional position adds
 * and NonNullable removes. NonNullable also rewrites `string & {}` to `string`; the two
 * have the same values, so the first is replaced by the second here.
 */
export function presentMembers(type: ts.UnionType, checker: ts.TypeChecker): ReadonlySet<ts.Type> {
  const out = new Set<ts.Type>();
  for (const member of type.types) {
    if ((member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) !== 0) continue;
    const parts = member.isIntersection() ? member.types.filter((part) => !isEmptyObject(part, checker)) : [];
    const [only, second] = parts;
    out.add(only !== undefined && second === undefined ? only : member);
  }
  return out;
}

function isEmptyObject(type: ts.Type, checker: ts.TypeChecker): boolean {
  return (
    (type.flags & ts.TypeFlags.Object) !== 0 &&
    type.getProperties().length === 0 &&
    type.getCallSignatures().length === 0 &&
    type.getConstructSignatures().length === 0 &&
    checker.getIndexInfosOfType(type).length === 0
  );
}

/** The well-known alias that has the type literal or function type of `symbol` at `position`. */
function meaningOfLiteral(
  symbol: ts.Symbol,
  position: EnclosingAlias["position"],
  index: TypeIndex,
): WellKnown | undefined {
  if ((symbol.flags & ts.SymbolFlags.TypeLiteral) === 0) return undefined;
  const declaration = symbol.declarations?.[0];
  const enclosing = declaration === undefined ? undefined : enclosingAlias(declaration);
  if (enclosing === undefined || enclosing.position !== position) return undefined;
  const aliasSymbol = index.checker.getSymbolAtLocation(enclosing.alias.name);
  return aliasSymbol === undefined ? undefined : typeMeaning(aliasSymbol, index);
}

/** Some entries of the table are values only, such as a class a module exports. */
function typeMeaning(symbol: ts.Symbol, index: TypeIndex): WellKnown | undefined {
  const wellKnown = index.symbols.get(symbol);
  if (wellKnown === undefined || wellKnown.kind === "unsupported") return undefined;
  return describesType(wellKnown) ? wellKnown : undefined;
}

function isReference(type: ts.Type): type is ts.TypeReference {
  return (
    (type.flags & ts.TypeFlags.Object) !== 0 &&
    // The flag test above establishes ObjectType.
    ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0
  );
}
