// The places in source files that write a set of types, in source order.
import ts from "typescript";
import { aliasDeclarationOf, referencedSymbol } from "../../syntax/ts-util.ts";
import { compareLiterals, type LiteralValue, sortLiterals } from "../../types/keys.ts";
import { literalValueOf } from "./types-literal.ts";

/** One written member, or several members whose order the source does not say. */
type Group = readonly ts.Type[];

export interface WrittenUnion {
  readonly groups: readonly Group[];
  /** The number of members. */
  readonly size: number;
  readonly declaredAt: number;
}

/** A type node that can denote a set. A reference to an alias is found at the body of the alias. */
type SetNode = ts.UnionTypeNode | ts.TypeOperatorNode | ts.IndexedAccessTypeNode;

const ABSENT = ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Null | ts.TypeFlags.Never;

export class WrittenSets {
  readonly literals = new LiteralSets();
  readonly byNode = new Map<ts.Node, WrittenUnion>();
  /** The first place that writes exactly this type. */
  readonly byType = new Map<ts.Type, WrittenUnion>();
  /** The unions with a member of this declaration. */
  readonly byMember = new Map<ts.Symbol, WrittenUnion[]>();

  /** `start` is the position of the first file in the order of the program. */
  constructor(
    files: readonly ts.SourceFile[],
    start: number,
    private readonly checker: ts.TypeChecker,
  ) {
    let base = start;
    for (const file of files) {
      this.search(file, base);
      base += file.end + 1;
    }
  }

  private search(file: ts.SourceFile, base: number): void {
    const visit = (node: ts.Node): void => {
      if (ts.isEnumDeclaration(node)) this.addEnum(node);
      else if (isSetNode(node)) this.addSet(node, base + node.pos);
      ts.forEachChild(node, visit);
    };
    visit(file);
  }

  private addEnum(node: ts.EnumDeclaration): void {
    const symbol = this.checker.getSymbolAtLocation(node.name);
    const type = symbol === undefined ? undefined : this.checker.getDeclaredTypeOfSymbol(symbol);
    if (type?.isUnion() === true) this.addLiterals(enumMembers(type));
  }

  private addSet(node: SetNode, declaredAt: number): void {
    const { checker } = this;
    const type = checker.getTypeFromTypeNode(node);
    if (!type.isUnion()) return;
    const all: Group[] = [];
    this.collect(node, all);
    const groups = all.map((group) => group.filter(isPresent));
    const present = type.types.filter(isPresent);
    if (present.every((member) => literalValueOf(member, checker) !== undefined)) return this.addLiterals(groups);
    const written: WrittenUnion = { groups, size: present.length, declaredAt };
    this.byNode.set(node, written);
    for (const same of [type, checker.getNonNullableType(type)]) if (!this.byType.has(same)) this.byType.set(same, written);
    for (const symbol of new Set(groups.flat().flatMap(symbolsOf))) {
      const known = this.byMember.get(symbol);
      if (known === undefined) this.byMember.set(symbol, [written]);
      else known.push(written);
    }
  }

  private addLiterals(groups: readonly Group[]): void {
    this.literals.add(
      groups.flatMap((group) => group.flatMap((member) => literalValueOf(member, this.checker) ?? []).sort(compareLiterals)),
    );
  }

  private collect(node: ts.TypeNode, out: Group[]): void {
    const { checker } = this;
    const inner = withoutParentheses(node);
    if (ts.isUnionTypeNode(inner)) {
      for (const member of inner.types) this.collect(member, out);
      return;
    }
    const type = checker.getTypeFromTypeNode(inner);
    if (!type.isUnion()) {
      out.push([type]);
      return;
    }
    if (ts.isTypeOperatorNode(inner) && inner.operator === ts.SyntaxKind.KeyOfKeyword) {
      const keys = checker.getPropertiesOfType(checker.getTypeFromTypeNode(inner.type)).map((property) => property.name);
      out.push(...keys.map((key) => type.types.filter((member) => member.isStringLiteral() && member.value === key)));
    } else if (ts.isIndexedAccessTypeNode(inner)) {
      // `(typeof MODES)[number]` of a constant tuple.
      const object = checker.getTypeFromTypeNode(inner.objectType);
      // isTupleType has established that the type is a reference.
      if (checker.isTupleType(object)) out.push(...checker.getTypeArguments(object as ts.TypeReference).map((element) => [element]));
    }
    const symbol = ts.isTypeReferenceNode(inner) ? referencedSymbol(inner, checker) : undefined;
    const body = symbol === undefined ? undefined : aliasDeclarationOf(symbol)?.type;
    if (body !== undefined) this.collect(body, out);
    else if (isEnum(type)) out.push(...enumMembers(type));
    // The rest of a set that was collected in part: a member counts where it occurs first.
    else out.push(type.types);
  }
}

/** Literal sets with the order each was added in first. */
class LiteralSets {
  private readonly root: LiteralNode = { next: new Map(), order: undefined };

  add(values: readonly LiteralValue[]): void {
    let node = this.root;
    for (const value of sortLiterals(values)) {
      let next = node.next.get(value);
      if (next === undefined) {
        next = { next: new Map(), order: undefined };
        node.next.set(value, next);
      }
      node = next;
    }
    node.order ??= [...new Set(values)];
  }

  /** `sorted` is in the order of `compareLiterals`, without duplicates. */
  get(sorted: readonly LiteralValue[]): readonly LiteralValue[] | undefined {
    let node: LiteralNode | undefined = this.root;
    for (const value of sorted) node = node?.next.get(value);
    return node?.order;
  }
}

/** The set of the values on the path from the root. A Map tells `1`, `"1"` and `true` apart. */
interface LiteralNode {
  readonly next: Map<LiteralValue, LiteralNode>;
  order: readonly LiteralValue[] | undefined;
}

/** The index of the member's group; the number of groups for a type that is not a member. */
export function rankIn({ groups }: WrittenUnion, member: ts.Type): number {
  const exact = groups.findIndex((group) => group.includes(member));
  if (exact >= 0) return exact;
  const symbols = symbolsOf(member);
  const related = groups.findIndex((group) => group.some((other) => symbolsOf(other).some((symbol) => symbols.includes(symbol))));
  return related >= 0 ? related : groups.length;
}

/** What an instance of a generic type has in common with the type its declaration writes. */
export function symbolsOf(type: ts.Type): readonly ts.Symbol[] {
  const symbol = type.getSymbol();
  return [...(type.aliasSymbol === undefined ? [] : [type.aliasSymbol]), ...(symbol === undefined ? [] : [symbol])];
}

export function withoutParentheses(node: ts.TypeNode): ts.TypeNode {
  let inner = node;
  while (ts.isParenthesizedTypeNode(inner)) inner = inner.type;
  return inner;
}

function isSetNode(node: ts.Node): node is SetNode {
  if (ts.isTypeOperatorNode(node)) return node.operator === ts.SyntaxKind.KeyOfKeyword;
  return ts.isUnionTypeNode(node) || ts.isIndexedAccessTypeNode(node);
}

function isEnum(type: ts.Type): boolean {
  return ((type.getSymbol()?.flags ?? 0) & ts.SymbolFlags.Enum) !== 0;
}

/** The checker creates the members of an enum in the order of the declaration, all at once. */
function enumMembers(type: ts.UnionType): readonly Group[] {
  return type.types.map((member) => [member]);
}

function isPresent(type: ts.Type): boolean {
  return (type.flags & ABSENT) === 0;
}
