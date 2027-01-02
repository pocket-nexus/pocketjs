// What the lowering of types is asked and answers, and what it reads from the node a type is
// written with.
import ts from "typescript";
import type { TyId } from "../../support/ids.ts";
import { aliasDeclarationOf, referencedSymbol } from "../../syntax/ts-util.ts";
import type { TypeEnv } from "./types-form.ts";

export interface LowerOptions {
  /**
   * Who wrote the type. "declared" (the default): a plain `number` in it is reported as
   * MT1010. "inferred": it is f64 without a diagnostic, and the caller decides. A plain
   * `number` in the declaration of a property is reported in both cases, once.
   */
  readonly plainNumber?: "declared" | "inferred";
}

export interface LoweredSignature {
  /** An optional parameter and one with a default is an option. A rest parameter is one array. */
  readonly params: TyId[];
  /** The awaited type of an async function. */
  readonly ret: TyId;
  /** Whether the return type is a promise. */
  readonly async: boolean;
}

/** What a type is to the numeric layer. Null for a type that is not one number type. */
export type NumericClass =
  | { readonly kind: "branded"; readonly ty: TyId }
  | { readonly kind: "plain" }
  | { readonly kind: "literal"; readonly value: number };

export type TypeDeclaration =
  | ts.InterfaceDeclaration
  | ts.TypeAliasDeclaration
  | ts.ClassLikeDeclaration
  | ts.EnumDeclaration;

/**
 * A reference to an alias whose type does not know it: for `type Half = Partial<P>` the
 * checker keeps the alias `Partial`.
 */
export function addAliasName({ checker, types }: TypeEnv, node: ts.TypeNode, ty: TyId): void {
  const symbol = ts.isTypeReferenceNode(node) ? referencedSymbol(node, checker) : undefined;
  const alias = symbol === undefined ? undefined : aliasDeclarationOf(symbol);
  if (alias === undefined || alias.typeParameters !== undefined) return;
  const def = types.get(ty);
  if (def.kind === "object") types.addShapeName(def.shape, alias.name.text);
  else if (def.kind === "enum") types.addEnumName(def.def, alias.name.text);
  else if (def.kind === "union") types.addUnionName(def.def, alias.name.text);
}

/** The node of `T` in the annotation `Promise<T>`; undefined when an alias hides it. */
export function argumentNode(annotation: ts.TypeNode | undefined, type: ts.Type, checker: ts.TypeChecker): ts.TypeNode | undefined {
  const argument = annotation !== undefined && ts.isTypeReferenceNode(annotation) ? annotation.typeArguments?.[0] : undefined;
  return argument !== undefined && checker.getTypeFromTypeNode(argument) === type ? argument : undefined;
}
