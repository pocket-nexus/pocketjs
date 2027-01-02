// What to write instead of a part of JavaScript's library that has no native form.
import ts from "typescript";
import type { FnContext } from "./context.ts";

/** What to write instead of a static function or a global one. */
export const ALTERNATIVES: ReadonlyMap<string, string> = new Map([
  ["Object.keys", "name the properties, or keep an array of the keys"],
  ["Object.values", "name the properties, or keep an array of the values"],
  ["Object.entries", "name the properties, or keep an array of records"],
  ["Object.assign", "assign each property, or write `{ ...a, ...b }`"],
  ["Object.freeze", "declare the properties `readonly`"],
  ["JSON.stringify", "build the text from the properties"],
  ["JSON.parse", "read the text with `split` and `parseInt`"],
  ["Array.isArray", "give the members of the union a property that tells them apart"],
  ["Array.of", "write an array literal"],
  ["Object.is", "compare with `===`, and test for NaN with `Number.isNaN`"],
  ["Number.isSafeInteger", "use `Number.isInteger`, and compare the value with the limits"],
  ["Math.log1p", "write `Math.log(1 + x)`"],
  ["Math.expm1", "write `Math.exp(x) - 1`"],
  ["Math.sinh", "write `(Math.exp(x) - Math.exp(-x)) / 2`"],
  ["Math.cosh", "write `(Math.exp(x) + Math.exp(-x)) / 2`"],
  ["Math.tanh", "write `1 - 2 / (Math.exp(2 * x) + 1)`"],
  ["Math.asinh", "write `Math.log(x + Math.sqrt(x * x + 1))`"],
  ["Math.acosh", "write `Math.log(x + Math.sqrt(x * x - 1))`"],
  ["Math.atanh", "write `Math.log((1 + x) / (1 - x)) / 2`"],
  ["Math.clz32", "count the bits in a loop over `x >>> 1`"],
  ["eval", "write the code in a module"],
  ["structuredClone", "use `copy` of the standard library"],
  ["setTimeout", "use `after` of the standard library in an asynchronous function"],
  ["setInterval", "use `frames` of the standard library in an asynchronous function"],
]);

/** The same for a value or a method of an object that only JavaScript's library makes, by the type it has there. */
const INSTANCE_ALTERNATIVES: ReadonlyMap<string, string> = new Map([
  ["RegExp", "test the text with `includes`, `startsWith` or `indexOf`, or compare its characters in a loop"],
  ["Date", "use `Date.now()`, which gives milliseconds"],
  ["DateConstructor", "use `Date.now()`, which gives milliseconds"],
  ["SymbolConstructor", "use a string literal, or a number that counts up"],
  ["IArguments", "declare a rest parameter: `...args`"],
]);

/** The advice for `node`, an expression whose declaration is in the library: a method, or the object itself. */
export function libraryAlternative({ checker }: FnContext, node: ts.Expression): string | undefined {
  const object = ts.isPropertyAccessExpression(node) ? node.expression : node;
  const symbol = checker.getTypeAtLocation(object).getSymbol();
  return symbol === undefined ? undefined : INSTANCE_ALTERNATIVES.get(symbol.name);
}
