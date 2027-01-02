// The declaration behind an alias that only names an instance of another alias.
import ts from "typescript";
import { aliasDeclarationOf, aliasedReference, referencedSymbol } from "../../syntax/ts-util.ts";

export interface AliasInstance {
  readonly symbol: ts.Symbol;
  readonly args: readonly ts.Type[];
}

/**
 * `Node` with `i32` for `type IntNode = Node<i32>`. The checker makes a type of its own for
 * each alias, but the two are one type to an author, and a recursive type is identified by
 * its alias. An alias whose body has a parameter inside a larger argument, as in
 * `type Lists<T> = Node<T[]>`, is returned as it is: the public API cannot instantiate `T[]`.
 */
export function forwardedAlias(instance: AliasInstance, checker: ts.TypeChecker): AliasInstance {
  let current = instance;
  // TypeScript rejects an alias that refers to itself without a type in between.
  for (let next: AliasInstance | undefined = current; next !== undefined; next = forwardOnce(current, checker)) current = next;
  return current;
}

function forwardOnce({ symbol, args }: AliasInstance, checker: ts.TypeChecker): AliasInstance | undefined {
  const reference = aliasedReference(symbol);
  const target = reference === undefined ? undefined : referencedSymbol(reference, checker);
  const declaration = target === undefined ? undefined : aliasDeclarationOf(target);
  if (reference === undefined || target === undefined || declaration === undefined) return undefined;
  const parameters = aliasDeclarationOf(symbol)?.typeParameters ?? [];
  const parameterTypes = parameters.map((parameter) => checker.getTypeAtLocation(parameter));
  const out: ts.Type[] = [];
  for (const [position, parameter] of (declaration.typeParameters ?? []).entries()) {
    // A parameter without an argument has its default, which can name the parameters before it.
    const written = reference.typeArguments?.[position];
    const node = written ?? parameter.default;
    if (node === undefined) return undefined;
    const type = checker.getTypeFromTypeNode(node);
    const own = parameterTypes.indexOf(type);
    const replaced = own < 0 ? type : args[own];
    const scope = written === undefined ? (declaration.typeParameters ?? []) : parameters;
    if (replaced === undefined || (own < 0 && mentions(node, scope, checker))) return undefined;
    out.push(replaced);
  }
  return { symbol: target, args: out };
}

function mentions(node: ts.Node, parameters: readonly ts.TypeParameterDeclaration[], checker: ts.TypeChecker): boolean {
  if (ts.isIdentifier(node)) {
    const declarations = checker.getSymbolAtLocation(node)?.declarations;
    return parameters.some((parameter) => declarations?.includes(parameter) === true);
  }
  return ts.forEachChild(node, (child) => mentions(child, parameters, checker)) === true;
}
