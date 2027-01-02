// Reads the members of an application configuration. Its values can come from a file that no
// type checker has seen.

import ts from "typescript";
import type { Diagnostics } from "../support/diag.ts";
import { NO_SPAN } from "../support/span.ts";
import { isIntegerIn } from "./options.ts";

/** The value of a build constant: what JSON can write. Arrays and objects nest at most MAX_CONSTANT_LEVELS deep. */
export type ConstantValue = null | boolean | number | string | readonly ConstantValue[] | { readonly [name: string]: ConstantValue };

/** An array or object that contains neither has one level. */
export const MAX_CONSTANT_LEVELS = 64;

/** The members of one object. Every error is about one member, which then has the given default or none. */
export class Members {
  private readonly values: Readonly<Record<string, unknown>>;

  /** `path` names the object in messages; it is empty for the configuration itself. `names`: the members it can have. */
  constructor(
    private readonly path: string,
    value: unknown,
    names: readonly string[],
    private readonly diagnostics: Diagnostics,
  ) {
    this.values = value === undefined ? {} : isRecord(value) ? value : this.wrong(path || "the configuration", "an object", value, {});
    for (const name of Object.keys(this.values)) {
      if (names.includes(name)) continue;
      const owner = path === "" ? "the configuration" : path;
      diagnostics.error("MT0001", NO_SPAN, `${owner} has the unknown member "${name}"`, { notes: [`members: ${names.join(", ")}`] });
    }
  }

  has(name: string): boolean {
    return this.any(name) !== undefined;
  }

  any(name: string): unknown {
    return Object.hasOwn(this.values, name) ? this.values[name] : undefined;
  }

  /** A text that is not empty. */
  text(name: string, otherwise: string): string {
    const value = this.any(name);
    if (typeof value === "string" && value.trim() !== "") return value;
    // The two paths of a program have no default.
    return value === undefined && otherwise !== "" ? otherwise : this.wrong(this.pathOf(name), "a text that is not empty", value, otherwise);
  }

  boolean(name: string, otherwise: boolean): boolean {
    const value = this.any(name);
    if (value === undefined) return otherwise;
    return typeof value === "boolean" ? value : this.wrong(this.pathOf(name), "true or false", value, otherwise);
  }

  /** Undefined when the member is absent or wrong: a rule about the stated value then has nothing to check. */
  integer(name: string, [least, most]: readonly [least: number, most: number]): number | undefined {
    const value = this.any(name);
    if (value === undefined || (typeof value === "number" && isIntegerIn(value, least, most))) return value;
    return this.wrong(this.pathOf(name), `an integer from ${least} through ${most}`, value, undefined);
  }

  oneOf<T extends string>(name: string, known: readonly T[], otherwise: T): T {
    const value = this.any(name);
    if (value === undefined) return otherwise;
    return known.find((one) => one === value) ?? this.wrong(this.pathOf(name), known.map((one) => `"${one}"`).join(" or "), value, otherwise);
  }

  object(name: string, names: readonly string[]): Members {
    return new Members(this.pathOf(name), this.any(name), names, this.diagnostics);
  }

  private pathOf(name: string): string {
    return this.path === "" ? name : `${this.path}.${name}`;
  }

  private wrong<T>(path: string, expected: string, value: unknown, otherwise: T): T {
    this.diagnostics.error("MT0001", NO_SPAN, `${path} must be ${expected}, not ${describe(value)}`);
    return otherwise;
  }
}

/** The constants ordered by name, so that their order in the configuration changes nothing. */
export function readConstants(value: unknown, diagnostics: Diagnostics): ReadonlyMap<string, ConstantValue> {
  const constants = new Map<string, ConstantValue>();
  const wrong = (message: string, help: string): void => diagnostics.error("MT0001", NO_SPAN, message, { help });
  if (value === undefined) return constants;
  if (!isRecord(value)) {
    wrong(`constants must be an object, not ${describe(value)}`, "map each name that the source declares with `declare const` to its value");
    return constants;
  }
  for (const name of Object.keys(value).sort()) {
    if (!isBindingName(name)) {
      wrong(`constants has the name "${name}", which no \`declare const\` can declare`, "a name is an identifier as the source declares and reads it: not a reserved word, `await`, `eval` or `arguments`, and without an escape");
      continue;
    }
    const read = constantOf(value[name], `constants.${name}`, new Set());
    if (read.kind === "value") constants.set(name, read.value);
    else if (read.kind === "deep") wrong(`constants.${name} nests more than ${MAX_CONSTANT_LEVELS} levels of arrays and objects`, "make the value flatter, or embed the data as a file");
    else wrong(`${read.path} is ${read.what}`, "a constant is null, a boolean, a finite number, a text, or an array or object of these");
  }
  return constants;
}

type ReadConstant =
  | { readonly kind: "value"; readonly value: ConstantValue }
  | { readonly kind: "wrong"; readonly path: string; readonly what: string }
  /** The value has too many levels. */
  | { readonly kind: "deep" };

/**
 * A copy, or the first part that no constant can have. `around`: the arrays and objects that
 * contain the value. Its size is the depth of the recursion, which MAX_CONSTANT_LEVELS bounds.
 */
function constantOf(value: unknown, path: string, around: Set<object>): ReadConstant {
  if (value === null || typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return { kind: "value", value };
  if (!Array.isArray(value) && !isRecord(value)) return { kind: "wrong", path, what: describe(value) };
  if (around.has(value)) return { kind: "wrong", path, what: "an object that contains itself" };
  if (around.size === MAX_CONSTANT_LEVELS) return { kind: "deep" };
  around.add(value);
  const read = partsOf(value, path, around);
  around.delete(value);
  return read;
}

function partsOf(value: readonly unknown[] | Readonly<Record<string, unknown>>, path: string, around: Set<object>): ReadConstant {
  if (isArray(value)) {
    const items: ConstantValue[] = [];
    for (const [i, item] of value.entries()) {
      const read = constantOf(item, `${path}[${i}]`, around);
      if (read.kind !== "value") return read;
      items.push(read.value);
    }
    return { kind: "value", value: items };
  }
  const fields: [string, ConstantValue][] = [];
  for (const [name, field] of Object.entries(value)) {
    const read = constantOf(field, `${path}.${name}`, around);
    if (read.kind !== "value") return read;
    fields.push([name, read.value]);
  }
  return { kind: "value", value: Object.fromEntries(fields) };
}

/** `Array.isArray` does not take a readonly array out of a union. */
function isArray(value: readonly unknown[] | Readonly<Record<string, unknown>>): value is readonly unknown[] {
  return Array.isArray(value);
}

/** An object literal or what JSON.parse makes of one. */
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

/** Names the grammar reads as identifiers and that a module can not declare or read. */
const NOT_IN_MODULES: readonly string[] = ["await", "eval", "arguments"];

/**
 * Whether the whole text is one identifier that a module can declare and an expression can
 * read. An identifier with a Unicode escape declares the name without it, so that text is no name.
 */
function isBindingName(text: string): boolean {
  if (NOT_IN_MODULES.includes(text)) return false;
  const scanner = ts.createScanner(ts.ScriptTarget.ESNext, false, ts.LanguageVariant.Standard, text);
  const kind = scanner.scan();
  const isName = kind === ts.SyntaxKind.Identifier || (kind > ts.SyntaxKind.LastFutureReservedWord && kind <= ts.SyntaxKind.LastKeyword);
  return isName && scanner.getTokenText() === text && scanner.getTokenValue() === text;
}

function describe(value: unknown): string {
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "number":
      return Object.is(value, -0) ? "-0" : String(value);
    case "bigint":
      return `the bigint ${value}`;
    case "boolean":
    case "undefined":
      return String(value);
    case "symbol":
      return "a symbol";
    case "function":
      return "a function";
    case "object":
      return value === null ? "null" : Array.isArray(value) ? "an array" : isRecord(value) ? "an object" : "an instance of a class";
  }
}
