// The order in which a union was written, and the property that tells its members apart.
import ts from "typescript";
import { aliasDeclarationOf, referencedSymbol } from "../../syntax/ts-util.ts";
import type { FieldForm, ObjectForm } from "./types-form.ts";

/**
 * The members in the order of the source. The checker sorts them by the creation order of
 * the types, which another file can change, and the first member is the default value of
 * an enum or union. `node` is where the union is written, when it has no alias.
 */
export function orderedMembers(
  members: readonly ts.Type[],
  type: ts.Type,
  node: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
): readonly ts.Type[] {
  const source = aliasBody(type) ?? node;
  if (source === undefined) return members;
  const written: ts.Type[] = [];
  collectMembers(source, checker, written);
  const rank = (member: ts.Type): number => {
    const exact = written.indexOf(member);
    if (exact >= 0) return exact;
    // An instance of a generic alias: its members share the symbols of the written ones.
    const symbol = member.getSymbol();
    const related = symbol === undefined ? -1 : written.findIndex((other) => other.getSymbol() === symbol);
    return related >= 0 ? related : written.length;
  };
  return [...members].sort((a, b) => rank(a) - rank(b));
}

function aliasBody(type: ts.Type): ts.TypeNode | undefined {
  return type.aliasSymbol === undefined ? undefined : aliasDeclarationOf(type.aliasSymbol)?.type;
}

function collectMembers(node: ts.TypeNode, checker: ts.TypeChecker, out: ts.Type[]): void {
  if (ts.isParenthesizedTypeNode(node)) return collectMembers(node.type, checker, out);
  if (ts.isUnionTypeNode(node)) {
    for (const member of node.types) collectMembers(member, checker, out);
    return;
  }
  const type = checker.getTypeFromTypeNode(node);
  if (!type.isUnion()) {
    out.push(type);
    return;
  }
  if (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.KeyOfKeyword) {
    const keys = checker.getPropertiesOfType(checker.getTypeFromTypeNode(node.type)).map((property) => property.name);
    out.push(...keys.flatMap((key) => type.types.filter((member) => member.isStringLiteral() && member.value === key)));
    return;
  }
  const symbol = ts.isTypeReferenceNode(node) ? referencedSymbol(node, checker) : undefined;
  const body = symbol === undefined ? undefined : aliasDeclarationOf(symbol)?.type;
  if (body === undefined) out.push(...type.types);
  else collectMembers(body, checker, out);
}

export interface Discriminant {
  readonly name: string;
  /** One per member, in the order of the members. */
  readonly tags: readonly { readonly value: string; readonly field: FieldForm }[];
}

/**
 * The first property in declaration order that has one string literal type in every member,
 * with distinct values. Without one, the first whose values repeat; null when no property
 * qualifies.
 */
export function discriminantOf(members: readonly ObjectForm[]): Discriminant | null {
  let repeating: Discriminant | null = null;
  for (const { name } of members[0]?.fields ?? []) {
    const tags: { readonly value: string; readonly field: FieldForm }[] = [];
    for (const member of members) {
      const field = member.fields.find((other) => other.name === name);
      if (field !== undefined && !field.optional && field.type.isStringLiteral()) tags.push({ value: field.type.value, field });
    }
    if (tags.length !== members.length) continue;
    if (new Set(tags.map((tag) => tag.value)).size === tags.length) return { name, tags };
    repeating ??= { name, tags };
  }
  return repeating;
}
