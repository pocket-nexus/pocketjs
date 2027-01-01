// One form for the two syntaxes of a destructuring pattern: the binding pattern of a
// declaration, and the array or object literal on the left of `=`.
import ts from "typescript";
import type { FnContext } from "./context.ts";
import { propertyName } from "./exprs-members.ts";

export type PatternNode = ts.BindingPattern | ts.ArrayLiteralExpression | ts.ObjectLiteralExpression;

/** What a part of the value goes to. */
export type PatternTarget = Pattern | PatternLeaf;

/** A new name, or the target of an assignment. */
export interface PatternLeaf {
  readonly kind: "leaf";
  readonly node: ts.Identifier | ts.Expression;
}

export interface PatternPart {
  /** The property name or the position. Null for a name that was reported. */
  readonly key: string | number | null;
  readonly target: PatternTarget;
  /** The expression after `=`. */
  readonly fallback: ts.Expression | null;
  readonly at: ts.Node;
}

export interface Pattern {
  readonly kind: "object" | "array";
  readonly node: PatternNode;
  /** In source order. */
  readonly parts: readonly PatternPart[];
  readonly rest: PatternTarget | null;
}

/** Reads the syntax with the patterns inside it. A property name that is no constant is reported. */
export function patternOf(cx: FnContext, node: PatternNode): Pattern {
  if (ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node)) return bindingPattern(cx, node);
  if (ts.isArrayLiteralExpression(node)) {
    const parts: PatternPart[] = [];
    let rest: PatternTarget | null = null;
    for (const [key, element] of node.elements.entries()) {
      if (ts.isSpreadElement(element)) rest = targetOf(cx, element.expression);
      else if (!ts.isOmittedExpression(element)) parts.push({ key, ...assigned(cx, element), at: element });
    }
    return { kind: "array", node, parts, rest };
  }
  const parts: PatternPart[] = [];
  let rest: PatternTarget | null = null;
  for (const property of node.properties) {
    if (ts.isSpreadAssignment(property)) rest = targetOf(cx, property.expression);
    else if (ts.isShorthandPropertyAssignment(property)) {
      parts.push({ key: property.name.text, target: { kind: "leaf", node: property.name }, fallback: property.objectAssignmentInitializer ?? null, at: property });
    } else if (ts.isPropertyAssignment(property)) {
      parts.push({ key: keyOf(cx, property.name), ...assigned(cx, property.initializer), at: property });
    }
    // TypeScript rejects a method or an accessor in a pattern.
  }
  return { kind: "object", node, parts, rest };
}

function bindingPattern(cx: FnContext, node: ts.BindingPattern): Pattern {
  const kind = ts.isObjectBindingPattern(node) ? "object" : "array";
  const parts: PatternPart[] = [];
  let rest: PatternTarget | null = null;
  for (const [position, element] of node.elements.entries()) {
    if (ts.isOmittedExpression(element)) continue;
    const { name, propertyName, initializer } = element;
    const target = targetOf(cx, name);
    if (element.dotDotDotToken !== undefined) rest = target;
    else parts.push({ key: kind === "array" ? position : keyOf(cx, propertyName ?? name), target, fallback: initializer ?? null, at: element });
  }
  return { kind, node, parts, rest };
}

/**
 * The checker's type of the value a pattern takes apart. The checker has it for a binding
 * pattern; an array or object literal on the left of `=` has the type of its targets, so
 * the type is found from the expression on the right. Undefined where that has no such part.
 */
export function sourceType(cx: FnContext, node: PatternNode): ts.Type | undefined {
  if (ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node)) return cx.tsType(node);
  return typeBelow(cx, node);
}

/** The type of the value the target `node` of an assignment takes. */
function typeBelow(cx: FnContext, node: ts.Expression): ts.Type | undefined {
  const { checker } = cx;
  const { parent } = node;
  const elementType = (array: ts.Type | undefined): ts.Type | undefined => array && checker.getIndexTypeOfType(array, ts.IndexKind.Number);
  const propertyType = (object: ts.Type | undefined, name: string): ts.Type | undefined => {
    const property = object && checker.getPropertyOfType(object, name);
    return property && checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(property, node));
  };
  if (ts.isParenthesizedExpression(parent)) return typeBelow(cx, parent);
  if (ts.isForOfStatement(parent)) return elementType(cx.tsType(parent.expression));
  // `target = value` inside a pattern is a target with a default.
  if (ts.isBinaryExpression(parent)) return isInPattern(parent) ? typeBelow(cx, parent) : cx.tsType(parent.right);
  if (ts.isArrayLiteralExpression(parent)) {
    const source = typeBelow(cx, parent);
    return propertyType(source, String(parent.elements.indexOf(node))) ?? elementType(source);
  }
  if (!ts.isPropertyAssignment(parent)) return undefined;
  const key = propertyName(cx, parent.name);
  return key === null ? undefined : propertyType(typeBelow(cx, parent.parent), key);
}

/** Whether an assignment stands where a pattern has a target. */
function isInPattern(node: ts.BinaryExpression): boolean {
  let inner: ts.Node = node;
  while (ts.isArrayLiteralExpression(inner.parent) || ts.isPropertyAssignment(inner.parent) || ts.isObjectLiteralExpression(inner.parent)) inner = inner.parent;
  const { parent } = inner;
  if (inner === node) return false;
  return (ts.isForOfStatement(parent) && parent.initializer === inner) || (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.left === inner);
}

/** The default expressions of a pattern and of the patterns in it. */
export function fallbacksOf({ parts, rest }: Pattern): readonly ts.Expression[] {
  const own = parts.flatMap(({ target, fallback }) => [...(fallback === null ? [] : [fallback]), ...(target.kind === "leaf" ? [] : fallbacksOf(target))]);
  return rest === null || rest.kind === "leaf" ? own : [...own, ...fallbacksOf(rest)];
}

/** The names and expressions a pattern and the patterns in it write. */
export function leavesOf({ parts, rest }: Pattern): readonly PatternLeaf[] {
  const targets = [...parts.map(({ target }) => target), ...(rest === null ? [] : [rest])];
  return targets.flatMap((target) => (target.kind === "leaf" ? [target] : leavesOf(target)));
}

function targetOf(cx: FnContext, node: ts.BindingName | ts.Expression): PatternTarget {
  const isPattern = ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node) || ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node);
  return isPattern ? patternOf(cx, node) : { kind: "leaf", node };
}

/** `target = fallback`, or the target alone. */
function assigned(cx: FnContext, element: ts.Expression): Pick<PatternPart, "target" | "fallback"> {
  if (ts.isBinaryExpression(element) && element.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    return { target: targetOf(cx, element.left), fallback: element.right };
  }
  return { target: targetOf(cx, element), fallback: null };
}

function keyOf(cx: FnContext, name: ts.PropertyName | ts.BindingName): string | null {
  const known = ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name) ? null : propertyName(cx, name);
  if (known !== null) return known;
  cx.error("MT2002", name, "the property name in the pattern is computed", { help: "write the name, or read the property with `object[key]`" });
  return null;
}
