// User newtypes: `Base & { readonly __newtype?: "Name" }`.
//
// The marker is recognised by its structure. A value of a scalar, array or well-known
// type has no property of an intersected object literal type, so a literal type with one
// optional property of a string literal type can only name the type. The well-known
// brands have been matched by symbol before this runs.
import ts from "typescript";
import { aliasDeclarationOf } from "../../syntax/ts-util.ts";
import { hasFlag, type TypeEnv, type TypeForm } from "./types-form.ts";

interface Marker {
  readonly member: ts.Type;
  readonly name: string;
}

/** Undefined for an intersection or union that is not a newtype. */
export function newtypeForm(
  type: ts.UnionOrIntersectionType,
  isRecord: (type: ts.Type) => boolean,
  env: TypeEnv,
): TypeForm | undefined {
  // An intersection with a union is distributed over its members: a newtype over
  // `boolean` is `(true & M) | (false & M)`.
  const alternatives = type.isUnion() ? type.types : [type];
  const [first] = alternatives;
  if (first === undefined || !first.isIntersection()) return undefined;
  for (const member of first.types) {
    const marker = markerOf(member, env.checker);
    if (marker === undefined) continue;
    const base = baseOf(type, alternatives, marker, isRecord, env.checker);
    if (base !== undefined) return { kind: "newtype", name: marker.name, base: base.type, baseNode: base.node ?? null };
  }
  return undefined;
}

/** The property an author wrote as a marker but made required, for the help of a diagnostic. */
export function requiredMarker(type: ts.IntersectionType, checker: ts.TypeChecker): ts.Symbol | undefined {
  for (const member of type.types) {
    const property = onlyProperty(member);
    if (property !== undefined && checker.getTypeOfSymbol(property).isStringLiteral()) return property;
  }
  return undefined;
}

function markerOf(member: ts.Type, checker: ts.TypeChecker): Marker | undefined {
  const property = onlyProperty(member);
  if (property === undefined || (property.flags & ts.SymbolFlags.Optional) === 0) return undefined;
  const payload = checker.getNonNullableType(checker.getTypeOfSymbol(property));
  return payload.isStringLiteral() ? { member, name: payload.value } : undefined;
}

function onlyProperty(member: ts.Type): ts.Symbol | undefined {
  const symbol = member.getSymbol();
  if (symbol === undefined || (symbol.flags & ts.SymbolFlags.TypeLiteral) === 0) return undefined;
  if (member.getCallSignatures().length > 0 || member.getConstructSignatures().length > 0) return undefined;
  const [property, second] = member.getProperties();
  return second === undefined ? property : undefined;
}

interface Base {
  readonly type: ts.Type;
  /** Where the base is written. Undefined when it is known from the members only. */
  readonly node: ts.TypeNode | undefined;
}

/**
 * The type the marker is intersected with. The checker flattens `i32 & M` into the parts
 * of `i32` and `M`, so the base is read from the intersection the marker is written in
 * and then compared with the remaining parts: with two markers only the outer one has a
 * base that covers them.
 */
function baseOf(
  type: ts.UnionOrIntersectionType,
  alternatives: readonly ts.Type[],
  { member }: Marker,
  isRecord: (type: ts.Type) => boolean,
  checker: ts.TypeChecker,
): Base | undefined {
  const rests: (readonly ts.Type[])[] = [];
  for (const alternative of alternatives) {
    if (!alternative.isIntersection() || !alternative.types.includes(member)) return undefined;
    const rest = alternative.types.filter((part) => part !== member);
    // Two object types are one merged shape, whatever their properties are.
    if (rest.every(isRecord)) return undefined;
    rests.push(rest);
  }
  const written = writtenBase(type, member, checker);
  if (written !== undefined && rests.every((rest) => covers(written.type, rest, checker))) return written;
  const [only, second] = rests;
  const [part, more] = only ?? [];
  if (second !== undefined || more !== undefined || part === undefined) return undefined;
  // A comparison narrows a newtype over `boolean` to one of its two members.
  return { type: hasFlag(part, ts.TypeFlags.BooleanLiteral) ? checker.getBooleanType() : part, node: undefined };
}

function writtenBase(type: ts.Type, marker: ts.Type, checker: ts.TypeChecker): Base | undefined {
  let node: ts.Node | undefined = marker.getSymbol()?.declarations?.[0];
  while (node !== undefined && ts.isParenthesizedTypeNode(node.parent)) node = node.parent;
  const parent = node?.parent;
  if (parent === undefined || !ts.isIntersectionTypeNode(parent)) return undefined;
  const [base, second] = parent.types.filter((member) => member !== node);
  if (base === undefined || second !== undefined) return undefined;
  const declared = checker.getTypeFromTypeNode(base);
  if (!hasFlag(declared, ts.TypeFlags.TypeParameter)) return { type: presentType(declared, checker), node: base };
  // `type Id<T> = T & M`: the base is the argument of the alias, written at the use.
  const parameters = (type.aliasSymbol && aliasDeclarationOf(type.aliasSymbol)?.typeParameters) ?? [];
  const position = parameters.findIndex((parameter) => checker.getTypeAtLocation(parameter) === declared);
  const argument = type.aliasTypeArguments?.[position];
  return argument === undefined ? undefined : { type: presentType(argument, checker), node: undefined };
}

/** `(T | undefined) & M` has no value `undefined`: the checker reduces `undefined & M` to never. */
function presentType(type: ts.Type, checker: ts.TypeChecker): ts.Type {
  return hasFlag(type, ts.TypeFlags.Union) ? checker.getNonNullableType(type) : type;
}

/** Whether `rest` are the parts of `base`, or of it narrowed to a literal by a comparison. */
function covers(base: ts.Type, rest: readonly ts.Type[], checker: ts.TypeChecker): boolean {
  const alternatives = base.isUnion() ? base.types : [base];
  return alternatives.some((alternative) => {
    const parts = alternative.isIntersection() ? alternative.types : [alternative];
    return (
      parts.length === rest.length &&
      rest.every((part) => parts.includes(part) || parts.includes(checker.getBaseTypeOfLiteralType(part)))
    );
  });
}
