// Object types: fields, functions, classes, intersections, and the declaration that
// identifies a class and a recursive type.
import ts from "typescript";
import { declarationOf } from "../../syntax/ts-util.ts";
import { ABSENCES } from "../../types/absence.ts";
import type { Absence } from "../../types/ty.ts";
import { forwardedAlias } from "./types-alias.ts";
import { newtypeForm, requiredMarker } from "./types-brand.ts";
import {
  declaredObjectSymbol,
  type FieldForm,
  type FnForm,
  hasFlag,
  isLibraryObject,
  isReference,
  type ObjectDecl,
  objectFlagsOf,
  type ParamForm,
  problem,
  samePresentType,
  type TypeEnv,
  type TypeForm,
  typeText,
} from "./types-form.ts";
import { hasUnresolvedKeys, isReadonlyProperty, isSymbolKeyed } from "./types-internals.ts";
import { literalValueOf } from "./types-literal.ts";

/** An object type that is not an array, a tuple or a type of the library table. */
export function objectForm(type: ts.Type, env: TypeEnv): TypeForm {
  if (isLibraryObject(type, env)) {
    const result = promiseResult(type, env);
    if (result !== undefined) return { kind: "task", result };
    return problem("MT1033", type, `${typeText(type, env)} is a JavaScript library object, which has no native representation`, {
      help: "use an array or an object type with the values you need",
    });
  }
  if (isCallable(type)) return callableForm(type, env);
  const heritage = baseClassClause(type);
  if (heritage !== undefined) {
    return problem("MT1037", type, `class ${typeText(type, env)} extends another class`, {
      labels: [{ node: heritage, message: "the base class is named here" }],
      help: "hold an instance of the other class in a field",
    });
  }
  return recordForm(type, env);
}

export function intersectionForm(type: ts.IntersectionType, env: TypeEnv): TypeForm {
  const { checker } = env;
  // `T & {}` is T without `undefined` and `null`, as NonNullable writes it.
  const parts = type.types.filter((part) => !isEmptyRecord(part, env));
  const [only, second] = parts;
  if (only !== undefined && second === undefined) {
    return hasFlag(only, ts.TypeFlags.TypeParameter) ? presentParameter(type, only, ABSENCES, env) : { kind: "same", as: only };
  }
  // The library's awaitables are `PromiseLike<T>` with the description of the wait. A task
  // has no properties, so the promise alone says what the value is.
  // Properties that the application adds to a promise have no representation.
  for (const part of parts) {
    const result = promiseResult(part, env);
    if (result !== undefined && !parts.some((other) => isOfApplication(other, env))) return { kind: "task", result };
  }
  const newtype = newtypeForm(type, (part) => isRecord(part, env), env);
  if (newtype !== undefined) return newtype;
  const other = parts.find((part) => !isRecord(part, env));
  if (other !== undefined) {
    const marker = requiredMarker(type, checker);
    return problem("MT1034", type, `${typeText(other, env)} in an intersection is not an object type with properties`, {
      help:
        marker === undefined
          ? "write one object type that has both parts as properties"
          : `make the marker property optional: \`readonly ${marker.name}?: …\``,
    });
  }
  return recordForm(type, env);
}

/** The flags of the types that hold one absent value and nothing else. */
const ABSENT_FLAGS = { undefined: ts.TypeFlags.Undefined | ts.TypeFlags.Void, null: ts.TypeFlags.Null } as const satisfies Record<Absence, ts.TypeFlags>;

/**
 * `T & {}` for a type parameter T: what NonNullable and a comparison with `undefined` give.
 * It is T when no argument can contain an `excluded` value. Otherwise an instance with the
 * argument `X | undefined` has the type X here, which a parameter cannot express.
 */
function presentParameter(type: ts.Type, parameter: ts.Type, excluded: readonly Absence[], env: TypeEnv): TypeForm {
  const constraint = env.checker.getBaseConstraintOfType(parameter);
  const alternatives = constraint?.isUnion() === true ? constraint.types : [constraint];
  const allowed = excluded.find((absent) => alternatives.some((part) => part === undefined || hasFlag(part, ABSENT_FLAGS[absent] | ts.TypeFlags.Unknown | ts.TypeFlags.Any)));
  if (allowed === undefined) return { kind: "same", as: parameter };
  const name = typeText(parameter, env);
  return problem("MT1045", type, `${typeText(type, env)} is ${name} without \`${allowed}\`, and ${name} can be a type that contains \`${allowed}\``, {
    help: `constrain the parameter, as in \`${parameter.getSymbol()?.name ?? "T"} extends {}\``,
  });
}

/**
 * `T & ({} | null)`, which `value !== undefined` gives, and `T & ({} | undefined)` for
 * `value !== null`. The checker distributes the first to `(T & {}) | (T & null)`.
 */
export function presentParameterUnion(type: ts.UnionType, env: TypeEnv): TypeForm | undefined {
  const [first] = type.types;
  const parameter = first?.isIntersection() === true ? first.types.find((part) => hasFlag(part, ts.TypeFlags.TypeParameter)) : undefined;
  if (parameter === undefined) return undefined;
  const isAbsent = (part: ts.Type): boolean => hasFlag(part, ABSENT_FLAGS.undefined | ABSENT_FLAGS.null);
  const rest = (part: ts.Type): boolean => part === parameter || isAbsent(part) || isEmptyRecord(part, env);
  const matches = type.types.every((member) => member.isIntersection() && member.types.includes(parameter) && member.types.every(rest));
  if (!matches) return undefined;
  const kept = type.types.flatMap((member) => (member.isIntersection() ? member.types.filter(isAbsent) : []));
  return presentParameter(type, parameter, ABSENCES.filter((absent) => !kept.some((part) => hasFlag(part, ABSENT_FLAGS[absent]))), env);
}

function isOfApplication(type: ts.Type, { program }: TypeEnv): boolean {
  return type.getSymbol()?.declarations?.some((node) => program.isApplicationFile(node.getSourceFile())) === true;
}

/** `T` for `Promise<T>` and `PromiseLike<T>`. */
export function promiseResult(type: ts.Type, { checker }: TypeEnv): ts.Type | undefined {
  const symbol = declaredObjectSymbol(type);
  if (symbol === undefined || !isReference(type)) return undefined;
  for (const name of ["Promise", "PromiseLike"]) {
    // The lookup starts in the global scope, so a user type of that name is not found.
    if (checker.resolveName(name, undefined, ts.SymbolFlags.Interface, false) === symbol) return checker.getTypeArguments(type)[0];
  }
  return undefined;
}

export function signatureForm(signature: ts.Signature, env: TypeEnv): FnForm {
  const { checker } = env;
  const params = signature.parameters.flatMap((parameter): ParamForm[] => {
    const type = checker.getTypeOfSymbol(parameter);
    const { valueDeclaration } = parameter;
    const declaration = valueDeclaration !== undefined && ts.isParameter(valueDeclaration) ? valueDeclaration : undefined;
    // `...args: [A, B]` is two parameters. `...args: T[]` is one array, filled by the call,
    // and so is the last element of `...args: [A, ...T[]]`.
    if (declaration?.dotDotDotToken !== undefined && checker.isTupleType(type) && isReference(type)) {
      // isTupleType has established that the target is a tuple type.
      const { elementFlags } = type.target as ts.TupleType;
      return checker.getTypeArguments(type).slice(0, elementFlags.length).map((element, position) => ({
        type: element,
        defaulted: false,
        rest: ((elementFlags[position] ?? 0) & ts.ElementFlags.Rest) !== 0,
      }));
    }
    return [{ type, defaulted: declaration?.initializer !== undefined, rest: false }];
  });
  const declared = signature.getReturnType();
  const awaited = promiseResult(declared, env);
  return { kind: "fn", params, ret: awaited ?? declared, async: awaited !== undefined };
}

function callableForm(type: ts.Type, env: TypeEnv): TypeForm {
  const [signature, overload] = type.getCallSignatures();
  const plain = type.getConstructSignatures().length === 0 && env.checker.getPropertiesOfType(type).length === 0;
  if (signature === undefined || overload !== undefined || !plain) {
    const what = signature === undefined ? "a constructor" : overload !== undefined ? "overloaded" : "a function with properties";
    return problem("MT1043", type, `the value of type ${typeText(type, env)} is ${what}`, {
      help: "use a function type with one call signature and no properties",
    });
  }
  if ((signature.getTypeParameters()?.length ?? 0) > 0) {
    return problem("MT1039", type, `the generic function type ${typeText(type, env)} is used as a value type`, {
      help: "write the function type with concrete types, or declare the function and call it by name",
    });
  }
  return signatureForm(signature, env);
}

function recordForm(type: ts.Type, env: TypeEnv): TypeForm {
  const { checker } = env;
  const [index] = checker.getIndexInfosOfType(type);
  if (index !== undefined) {
    const { declaration } = index;
    return problem("MT1030", type, `${typeText(type, env)} has an open set of keys`, {
      ...(declaration !== undefined ? { labels: [{ node: declaration, message: "the index signature is here" }] } : {}),
      help: "list the keys, as in `Record<\"a\" | \"b\", T>`, or use an array of entries",
    });
  }
  if (hasUnresolvedKeys(type, checker)) {
    return problem("MT1040", type, `the properties of ${typeText(type, env)} depend on a type parameter`, {
      help: "use the mapped type with a concrete type argument",
    });
  }
  const fields: FieldForm[] = [];
  const isOfClass = declaredObjectSymbol(type)?.valueDeclaration !== undefined;
  for (const property of checker.getPropertiesOfType(type)) {
    if (isClassMember(property, type)) continue;
    const declaration = declarationOf(property);
    // An intersection or an interface that takes its properties from a class is a record, and
    // a private name belongs to the instances of its class alone.
    // A quoted name that looks like a private one was reported with the class.
    if (property.name.startsWith("#") && declaration !== undefined && isOfClass !== isPrivateName(declaration)) continue;
    if (isSymbolKeyed(property)) {
      return problem("MT1033", type, `${typeText(type, env)} has a property with a symbol as its key`, {
        ...(declaration !== undefined ? { labels: [{ node: declaration, message: "the key of this property is a symbol" }] } : {}),
        help: "use a property name",
      });
    }
    fields.push(fieldForm(property, declaration, env));
  }
  return { kind: "object", fields, name: nameOf(type), decl: declOf(type, env) };
}

function fieldForm(property: ts.Symbol, declaration: ts.Declaration | undefined, env: TypeEnv): FieldForm {
  const { checker } = env;
  const type = checker.getTypeOfSymbol(property);
  const annotation = declaration === undefined ? undefined : annotationOf(declaration);
  const declares =
    declaration !== undefined &&
    (annotation !== undefined || ts.isPropertyDeclaration(declaration) || ts.isMethodSignature(declaration)) &&
    // False for an instance of a generic type, whose field type has the arguments in it.
    samePresentType(checker.getTypeAtLocation(declaration), type, checker);
  return {
    name: property.name,
    type,
    optional: (property.flags & ts.SymbolFlags.Optional) !== 0,
    readonly: isReadonlyProperty(property),
    declaration: declaration ?? null,
    owner: declares ? (annotation ?? declaration) : null,
    annotation: declares ? annotation : undefined,
  };
}

/** Whether the declaration is that of a class member with a `#` name. */
function isPrivateName(declaration: ts.Declaration): boolean {
  const name = ts.getNameOfDeclaration(declaration);
  return name !== undefined && ts.isPrivateIdentifier(name);
}

function annotationOf(declaration: ts.Declaration): ts.TypeNode | undefined {
  return ts.isPropertySignature(declaration) ||
    ts.isPropertyDeclaration(declaration) ||
    ts.isParameter(declaration) ||
    ts.isGetAccessorDeclaration(declaration)
    ? declaration.type
    : undefined;
}

/** Methods and accessors of a class are functions of the class. A mapped type copies them as properties. */
function isClassMember(property: ts.Symbol, type: ts.Type): boolean {
  if ((objectFlagsOf(type) & ts.ObjectFlags.Mapped) !== 0) return false;
  if ((property.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor)) === 0) return false;
  return property.declarations?.some((declaration) => ts.isClassLike(declaration.parent)) === true;
}

function baseClassClause(type: ts.Type): ts.Node | undefined {
  const declaration = declaredObjectSymbol(type)?.valueDeclaration;
  if (declaration === undefined || !ts.isClassLike(declaration)) return undefined;
  return declaration.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword);
}

function isCallable(type: ts.Type): boolean {
  return type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0;
}

/** A type whose values are records of properties: no array, function or library object. */
export function isRecord(type: ts.Type, env: TypeEnv): boolean {
  if (type.isIntersection()) return type.types.every((part) => isRecord(part, env));
  return (
    hasFlag(type, ts.TypeFlags.Object) &&
    !env.checker.isArrayType(type) &&
    !env.checker.isTupleType(type) &&
    !isCallable(type) &&
    !isLibraryObject(type, env)
  );
}

function isEmptyRecord(type: ts.Type, env: TypeEnv): boolean {
  return (
    isRecord(type, env) &&
    declaredObjectSymbol(type) === undefined &&
    env.checker.getPropertiesOfType(type).length === 0 &&
    env.checker.getIndexInfosOfType(type).length === 0
  );
}

/** One instance of a generic type does not own the name. */
function nameOf(type: ts.Type): string | null {
  const symbol = declaredObjectSymbol(type);
  if (symbol !== undefined) return isReference(type) && hasArguments(type) ? null : nameOfSymbol(symbol);
  return type.aliasSymbol !== undefined && type.aliasTypeArguments === undefined ? type.aliasSymbol.name : null;
}

function hasArguments(type: ts.TypeReference): boolean {
  return (type.target.typeParameters?.length ?? 0) > 0;
}

/** Null for a class expression without a name. */
function nameOfSymbol(symbol: ts.Symbol): string | null {
  const declaration = symbol.declarations?.[0];
  const name = declaration === undefined ? undefined : ts.getNameOfDeclaration(declaration);
  return name !== undefined && ts.isIdentifier(name) ? name.text : null;
}

/** What messages call a class without a name. */
const ANONYMOUS_CLASS = "(anonymous class)";

function declOf(type: ts.Type, env: TypeEnv): ObjectDecl | null {
  const declared = declaredObjectSymbol(type);
  const alias =
    declared === undefined && type.aliasSymbol !== undefined
      ? forwardedAlias({ symbol: type.aliasSymbol, args: type.aliasTypeArguments ?? [] }, env.checker)
      : undefined;
  const symbol = declared ?? alias?.symbol;
  if (symbol === undefined) return unionMemberDecl(type, env.checker);
  const isClass = (symbol.flags & ts.SymbolFlags.Class) !== 0;
  const written = nameOfSymbol(symbol);
  const name = written ?? (isClass ? ANONYMOUS_CLASS : null);
  const node = symbol.declarations?.[0];
  if (name === null || node === undefined) return null;
  const kind = !isClass ? "type" : written === null ? "anonymous-class" : "class";
  if (alias !== undefined) {
    return { kind, symbol, name, node, args: [...outerTypeParameters(node, env.checker), ...alias.args], union: null };
  }
  // A reference can carry the type of `this` after the arguments.
  const count = isReference(type) ? (type.target.typeParameters?.length ?? 0) : 0;
  const args = isReference(type) ? env.checker.getTypeArguments(type).slice(0, count) : [];
  return { kind, symbol, name, node, args, union: null };
}

/** The parameters of the generic functions and classes around an alias, on which its body can depend. */
export function outerTypeParameters(node: ts.Node, checker: ts.TypeChecker): readonly ts.Type[] {
  const out: ts.Type[] = [];
  for (let current = node.parent; current !== undefined; current = current.parent) {
    if (!ts.isFunctionLike(current) && !ts.isClassLike(current)) continue;
    for (const parameter of current.typeParameters ?? []) out.push(checker.getTypeAtLocation(parameter));
  }
  return out;
}

/**
 * `{ kind: "add"; left: Expr }` in `type Expr = … | { kind: "add"; left: Expr }`. The
 * object type has no name, but its place in the alias identifies it.
 */
function unionMemberDecl(type: ts.Type, checker: ts.TypeChecker): ObjectDecl | null {
  const symbol = type.getSymbol();
  const node = symbol?.declarations?.[0];
  if (symbol === undefined || node === undefined || !ts.isTypeLiteralNode(node)) return null;
  let parent: ts.Node = node.parent;
  let inUnion = false;
  while (ts.isParenthesizedTypeNode(parent) || ts.isUnionTypeNode(parent)) {
    inUnion ||= ts.isUnionTypeNode(parent);
    parent = parent.parent;
  }
  if (!inUnion || !ts.isTypeAliasDeclaration(parent)) return null;
  const tag = literalProperty(node, checker);
  const name = tag === undefined ? parent.name.text : `${parent.name.text}.${tag}`;
  return { kind: "type", symbol, name, node, args: null, union: checker.getSymbolAtLocation(parent.name) ?? null };
}

/** The value of the first property with a literal type, which tells union members apart. */
function literalProperty(node: ts.TypeLiteralNode, checker: ts.TypeChecker): string | undefined {
  for (const member of node.members) {
    if (!ts.isPropertySignature(member) || member.type === undefined || !ts.isLiteralTypeNode(member.type)) continue;
    const value = literalValueOf(checker.getTypeFromTypeNode(member.type), checker);
    if (value !== undefined) return String(value);
  }
  return undefined;
}
