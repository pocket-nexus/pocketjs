// The value a canonical text stands for, given its type: the inverse of interp-canon.ts.
// Arguments of a call are written in this form. The text has no blanks.

import { bug, unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { LiteralValue } from "../types/keys.ts";
import { expectKind } from "../types/ty.ts";
import { convertNumber, intSpec, roundFloat } from "./interp-num.ts";
import { isIdentifierUnit, literalText } from "./interp-canon.ts";
import type { ValueTypes } from "./interp-types.ts";
import { NONE, seq, some, UNIT, type Value } from "./interp-value.ts";

/** The text has no value of the type. */
export class CanonParseError extends Error {
  override readonly name = "CanonParseError";
}

/** A text by its syntax alone. A word is a number, `true`, `false`, `undefined` or `null`. */
type Node =
  | { readonly kind: "word"; readonly text: string }
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "list"; readonly items: readonly Node[] }
  /** `name` is that of the class, null for an object without one. */
  | { readonly kind: "object"; readonly name: string | null; readonly fields: ReadonlyMap<string, Node> };

const ABSENT: Node = { kind: "word", text: "undefined" };

export function parseCanonText(text: string, ty: TyId, types: ValueTypes): Value {
  return new Conversion(types).value(new Reader(text).whole(), ty);
}

function fail(message: string): never {
  throw new CanonParseError(message);
}

class Reader {
  private at = 0;

  constructor(private readonly text: string) {}

  whole(): Node {
    const node = this.node();
    return this.at === this.text.length ? node : fail(`unexpected text at ${this.at} in ${this.text}`);
  }

  private node(): Node {
    switch (this.text[this.at]) {
      case "[":
        return { kind: "list", items: this.items("]", () => this.node()) };
      case "{":
        return this.object(null);
      case '"':
        return { kind: "string", value: this.string() };
      default:
        return this.wordOrInstance();
    }
  }

  private object(name: string | null): Node {
    return { kind: "object", name, fields: new Map(this.items("}", () => this.field())) };
  }

  private wordOrInstance(): Node {
    const text = this.word((char) => char !== "," && char !== "]" && char !== "}" && char !== "{");
    return this.text[this.at] === "{" ? this.object(text) : { kind: "word", text };
  }

  private items<T>(close: string, item: () => T): T[] {
    const items: T[] = [];
    this.at += 1;
    if (this.text[this.at] !== close) items.push(item());
    while (this.text[this.at] === ",") {
      this.at += 1;
      items.push(item());
    }
    this.expect(close);
    return items;
  }

  private field(): readonly [string, Node] {
    const name = this.text[this.at] === '"' ? this.string() : this.word((char) => isIdentifierUnit(char.charCodeAt(0)));
    this.expect(":");
    return [name, this.node()];
  }

  private expect(char: string): void {
    if (this.text[this.at] !== char) fail(`expected "${char}" at ${this.at} in ${this.text}`);
    this.at += 1;
  }

  private word(belongs: (char: string) => boolean): string {
    const start = this.at;
    for (let char = this.text[this.at]; char !== undefined && belongs(char); char = this.text[this.at]) this.at += 1;
    return this.at > start ? this.text.slice(start, this.at) : fail(`expected a value at ${start} in ${this.text}`);
  }

  private string(): string {
    const start = this.at;
    this.at += 1;
    while (this.at < this.text.length && this.text[this.at] !== '"') this.at += this.text[this.at] === "\\" ? 2 : 1;
    this.expect('"');
    const value: unknown = JSON.parse(this.text.slice(start, this.at));
    return typeof value === "string" ? value : fail("expected a string");
  }
}

class Conversion {
  constructor(private readonly types: ValueTypes) {}

  value(node: Node, id: TyId): Value {
    const ty = this.types.get(id);
    switch (ty.kind) {
      case "unit":
        return isWord(node, "undefined") ? UNIT : misfit(node, "undefined");
      case "null":
        return isWord(node, "null") ? UNIT : misfit(node, "null");
      case "bool":
        return isWord(node, "true") ? true : isWord(node, "false") ? false : misfit(node, "a bool");
      case "int":
      case "usize": {
        const exact = integerOf(node);
        const value = convertNumber(exact, ty, ty);
        return BigInt(value) === exact ? value : misfit(node, `an integer of ${intSpec(ty)?.bits} bits`);
      }
      case "float":
        return roundFloat(numberOf(node), ty);
      case "str":
        return node.kind === "string" ? node.value.toWellFormed() : misfit(node, "a string");
      case "enum": {
        const text = node.kind === "string" ? JSON.stringify(node.value) : node.kind === "word" ? node.text : misfit(node, "a literal");
        const variant = this.types.interner.enumDef(ty.def).variants.findIndex((literal) => literalText(literal) === text);
        return variant >= 0 ? { kind: "enum", variant } : misfit(node, "a variant of the enum");
      }
      case "newtype":
        return { kind: "newtype", value: this.value(node, this.types.interner.newtype(ty.def).base) };
      case "option":
        return isWord(node, ty.absent) ? NONE : some(this.value(node, ty.inner));
      case "array":
        return this.list(node, () => ty.elem);
      case "fixed":
        return this.list(node, () => ty.elem, ty.len);
      case "tuple":
        return this.list(node, (i) => ty.elems[i] ?? bug("a tuple with too few types"), ty.elems.length);
      case "cap": {
        const value = this.value(node, ty.inner);
        const size = typeof value === "string" ? Buffer.byteLength(value) : node.kind === "list" ? node.items.length : 0;
        return size <= ty.capacity ? value : misfit(node, `a value within the capacity ${ty.capacity}`);
      }
      case "object":
        return this.struct(node, id);
      case "union": {
        const { discriminant, variants } = this.types.interner.unionDef(ty.def);
        const tag = node.kind === "object" ? node.fields.get(discriminant) : undefined;
        const index = variants.findIndex((variant) => tag !== undefined && isLiteral(tag, variant.tag));
        const variant = this.types.program.types.unions.get(ty.def).variantNames[index];
        return variant === undefined ? misfit(node, "a member of the union") : { kind: "union", variant, member: this.struct(node, this.types.memberOf(id, variant)) };
      }
      case "error":
      case "never":
      case "fn":
      case "cell":
      case "view":
      case "noderef":
      case "task":
      case "param":
      case "sum":
      case "unitref":
      case "instance":
      case "unitdata":
        return bug(`a value of the type kind "${ty.kind}" has no canonical text`);
      default:
        return unreachable(ty, "type");
    }
  }

  private list(node: Node, elem: (index: number) => TyId, length?: number): Value {
    if (node.kind !== "list" || (length !== undefined && node.items.length !== length)) return misfit(node, length === undefined ? "a list" : `a list of ${length}`);
    return seq(node.items.map((item, i) => this.value(item, elem(i))));
  }

  /** A property that the text leaves out, or a private name, which it never has, is `undefined`, which a required field of another type rejects. */
  private struct(node: Node, ty: TyId): Value {
    const { interner } = this.types;
    const { shape } = expectKind(this.types.get(ty), "object");
    const className = interner.className(shape);
    if (node.kind !== "object" || node.name !== className) return misfit(node, className === null ? "an object" : `an instance of ${className}`);
    const layout = this.types.structFields(ty);
    for (const name of node.fields.keys()) if (interner.isPrivate(shape, name) || !layout.some((field) => field.name === name)) fail(`the type has no field "${name}"`);
    return { kind: "struct", fields: new Map(layout.map((field) => [field.name, this.value(node.fields.get(field.name) ?? ABSENT, field.ty)])) };
  }
}

function isWord(node: Node, text: string): boolean {
  return node.kind === "word" && node.text === text;
}

function isLiteral(node: Node, literal: LiteralValue): boolean {
  return typeof literal === "string" ? node.kind === "string" && node.value === literal : isWord(node, String(literal));
}

function integerOf(node: Node): bigint {
  const digits = node.kind === "word" ? (node.text.startsWith("-") ? node.text.slice(1) : node.text) : "";
  const decimal = digits !== "" && [...digits].every((char) => char >= "0" && char <= "9");
  return node.kind === "word" && decimal ? BigInt(node.text) : misfit(node, "an integer");
}

function numberOf(node: Node): number {
  const value = node.kind === "word" ? Number(node.text) : Number.NaN;
  return Number.isNaN(value) && !isWord(node, "NaN") ? misfit(node, "a number") : value;
}

function misfit(node: Node, expected: string): never {
  return fail(`${describe(node)} is not ${expected}`);
}

function describe(node: Node): string {
  switch (node.kind) {
    case "word":
      return node.text;
    case "string":
      return JSON.stringify(node.value);
    case "list":
      return `a list of ${node.items.length}`;
    case "object":
      return node.name === null ? "an object" : `an instance of ${node.name}`;
    default:
      return unreachable(node, "canonical text");
  }
}
