// Lexical helpers of the HIR printer.

const IDENTIFIER = /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u;

/** A string literal on one line. JSON and TypeScript agree on its syntax. */
export function quote(text: string): string {
  return JSON.stringify(text);
}

/** A property name as it is written in an object literal. */
export function propertyKey(name: string): string {
  return IDENTIFIER.test(name) ? name : quote(name);
}

export function propertyAccess(name: string): string {
  return IDENTIFIER.test(name) ? `.${name}` : `[${quote(name)}]`;
}

/** Literal text inside a template literal. */
export function templateText(text: string): string {
  return quote(text).slice(1, -1).replaceAll("`", "\\`").replaceAll("${", "\\${");
}

/** Keeps `1.0` apart from the integer `1`, and `-0.0` from `0.0`. */
export function floatText(value: number): string {
  const text = Object.is(value, -0) ? "-0" : String(value);
  return Number.isInteger(value) && !text.includes("e") ? `${text}.0` : text;
}
