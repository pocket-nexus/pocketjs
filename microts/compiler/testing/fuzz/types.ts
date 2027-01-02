// The types of a generated program and the steps that lead from a value to its parts.

import { bug, unreachable } from "../../support/assert.ts";

export type Ty =
  | { readonly kind: "i32" }
  | { readonly kind: "f64" }
  | { readonly kind: "bool" }
  | { readonly kind: "str" }
  | { readonly kind: "unit" }
  | { readonly kind: "array"; readonly elem: Ty }
  | { readonly kind: "tuple"; readonly items: readonly Ty[] }
  | { readonly kind: "option"; readonly inner: Ty; readonly absent: Absent }
  /** `arg`: of an instance of a generic interface. Its name has the text of the argument. */
  | { readonly kind: "record"; readonly name: string; readonly arg?: Ty }
  | { readonly kind: "class"; readonly name: string }
  | { readonly kind: "union"; readonly name: string }
  /** A union after a test of its tag. */
  | { readonly kind: "member"; readonly union: string; readonly tag: string }
  | { readonly kind: "fn"; readonly params: readonly Ty[]; readonly ret: Ty }
  /** A type parameter of the generic function around it. */
  | { readonly kind: "var"; readonly name: string };

/** The value of an optional type that stands for no value. */
export type Absent = "undefined" | "null";

export const F64: Ty = { kind: "f64" };
export const I32: Ty = { kind: "i32" };
export const BOOL: Ty = { kind: "bool" };
export const STR: Ty = { kind: "str" };
export const UNIT: Ty = { kind: "unit" };
export const arrayOf = (elem: Ty): Ty => ({ kind: "array", elem });
export const optionOf = (inner: Ty, absent: Absent = "undefined"): Ty => ({ kind: "option", inner, absent });
export const record = (name: string): Ty => ({ kind: "record", name });

/** The type in the source. Two types are equal when their texts are. */
export function text(ty: Ty): string {
  switch (ty.kind) {
    case "i32":
      return "i32";
    case "f64":
      return "f64";
    case "bool":
      return "boolean";
    case "str":
      return "string";
    case "unit":
      return "void";
    case "array":
      return ty.elem.kind === "option" || ty.elem.kind === "fn" ? `(${text(ty.elem)})[]` : `${text(ty.elem)}[]`;
    case "tuple":
      return `[${ty.items.map(text).join(", ")}]`;
    case "option":
      return ty.inner.kind === "fn" ? `(${text(ty.inner)}) | ${ty.absent}` : `${text(ty.inner)} | ${ty.absent}`;
    case "record":
    case "class":
    case "union":
    case "var":
      return ty.name;
    case "member":
      return `Extract<${ty.union}, { kind: "${ty.tag}" }>`;
    case "fn":
      return `(${ty.params.map((param, i) => `a${i}: ${text(param)}`).join(", ")}) => ${text(ty.ret)}`;
    default:
      return unreachable(ty, "type");
  }
}

/** The type with the arguments in the place of the parameters. */
export function substitute(ty: Ty, args: ReadonlyMap<string, Ty>): Ty {
  switch (ty.kind) {
    case "var":
      return args.get(ty.name) ?? ty;
    case "array":
      return arrayOf(substitute(ty.elem, args));
    case "option":
      return { ...ty, inner: substitute(ty.inner, args) };
    case "tuple":
      return { ...ty, items: ty.items.map((item) => substitute(item, args)) };
    case "fn":
      return { kind: "fn", params: ty.params.map((param) => substitute(param, args)), ret: substitute(ty.ret, args) };
    case "record":
      return ty.arg === undefined ? ty : instanceOf(genericName(ty.name), substitute(ty.arg, args));
    case "i32":
    case "f64":
    case "bool":
    case "str":
    case "unit":
    case "class":
    case "union":
    case "member":
      return ty;
    default:
      return unreachable(ty, "type");
  }
}

/** `Box<P>` */
export const instanceOf = (generic: string, arg: Ty): Ty => ({ kind: "record", name: `${generic}<${text(arg)}>`, arg });
/** The name of the declaration: `Box` of `Box<P>`. */
export const genericName = (name: string): string => name.split("<")[0] ?? name;

/** Whether the type has a type parameter inside. */
export function isOpen(ty: Ty): boolean {
  switch (ty.kind) {
    case "var":
      return true;
    case "array":
      return isOpen(ty.elem);
    case "option":
      return isOpen(ty.inner);
    case "tuple":
      return ty.items.some(isOpen);
    case "fn":
      return ty.params.some(isOpen) || isOpen(ty.ret);
    case "record":
      return ty.arg !== undefined && isOpen(ty.arg);
    default:
      return false;
  }
}

export const isSame = (a: Ty, b: Ty): boolean => text(a) === text(b);

/** An object, array or tuple, or something that can hold one: a second name of it can be observed. */
export function isAggregate(ty: Ty): boolean {
  switch (ty.kind) {
    case "i32":
    case "f64":
    case "bool":
    case "str":
    case "unit":
      return false;
    case "option":
      return isAggregate(ty.inner);
    case "array":
    case "tuple":
    case "record":
    case "class":
    case "union":
    case "member":
    case "fn":
    // An argument can be an object.
    case "var":
      return true;
    default:
      return unreachable(ty, "type");
  }
}

export interface Field {
  readonly name: string;
  readonly ty: Ty;
  /** Declared with `?`. `ty` is then an option. */
  readonly optional: boolean;
}

export interface Member {
  readonly tag: string;
  readonly fields: readonly Field[];
}

/** The declarations of the types of one program. */
export class Universe {
  readonly records = new Map<string, readonly Field[]>();
  /** Interfaces with the type parameter `T`. */
  readonly generics = new Map<string, readonly Field[]>();
  readonly classes = new Map<string, readonly Field[]>();
  readonly unions = new Map<string, readonly Member[]>();
  /** By the text of a type: a type with more properties whose values it takes. */
  readonly widened = new Map<string, Ty>();
  private readonly distances = new Map<string, number>();

  /** The fields an expression of the type has without a test. */
  fields(ty: Ty): readonly Field[] {
    switch (ty.kind) {
      case "record":
        return this.recordFields(ty);
      case "class":
        return this.classes.get(ty.name) ?? bug(`no class ${ty.name}`);
      case "member":
        return this.members(ty.union).find(({ tag }) => tag === ty.tag)?.fields ?? bug(`no member ${ty.tag}`);
      case "union": {
        const [first, ...rest] = this.members(ty.name);
        if (first === undefined) return bug("a union without members");
        return first.fields.filter(({ name, ty: type }) => rest.every(({ fields }) => fields.some((field) => field.name === name && isSame(field.ty, type))));
      }
      case "i32":
      case "f64":
      case "bool":
      case "str":
      case "unit":
      case "array":
      case "tuple":
      case "option":
      case "fn":
      case "var":
        return [];
      default:
        return unreachable(ty, "type");
    }
  }

  private recordFields({ name, arg }: Extract<Ty, { readonly kind: "record" }>): readonly Field[] {
    if (arg === undefined) return this.records.get(name) ?? bug(`no record ${name}`);
    const fields = this.generics.get(genericName(name)) ?? bug(`no generic record ${name}`);
    return fields.map((field) => ({ ...field, ty: substitute(field.ty, new Map([["T", arg]])) }));
  }

  members(union: string): readonly Member[] {
    return this.unions.get(union) ?? bug(`no union ${union}`);
  }

  /** One projection from a value of the type. */
  steps(ty: Ty): readonly Step[] {
    switch (ty.kind) {
      case "array":
        return [{ kind: "elem", ty: ty.elem }];
      case "option":
        return [{ kind: "some", ty: ty.inner }];
      case "tuple":
        return ty.items.map((type, index) => ({ kind: "item", index, ty: type }));
      default:
        return this.fields(ty).map(({ name, ty: type }) => ({ kind: "field", name, ty: type }));
    }
  }

  /**
   * The smallest number of steps from a value of one type to a part of another. Infinity:
   * there is none. A step that assumes a value to be present counts as three, because a
   * program that takes it often traps.
   */
  distance(from: Ty, to: Ty): number {
    const target = text(to);
    const key = `${text(from)} -> ${target}`;
    const known = this.distances.get(key);
    if (known !== undefined) return known;
    const seen = new Set([text(from)]);
    const levels: Ty[][] = [[from]];
    let found = Infinity;
    for (let length = 0; length < levels.length && found === Infinity; length++) {
      for (const ty of levels[length] ?? []) {
        if (text(ty) === target) found = length;
        for (const step of this.steps(ty)) {
          if (seen.has(text(step.ty))) continue;
          seen.add(text(step.ty));
          const at = length + costOf(step);
          while (levels.length <= at) levels.push([]);
          levels[at]?.push(step.ty);
        }
      }
    }
    this.distances.set(key, found);
    return found;
  }
}

export type Step =
  | { readonly kind: "field"; readonly name: string; readonly ty: Ty }
  | { readonly kind: "item"; readonly index: number; readonly ty: Ty }
  | { readonly kind: "elem"; readonly ty: Ty }
  | { readonly kind: "some"; readonly ty: Ty };

/** What a step adds to the distance. */
export const costOf = (step: Step): number => (step.kind === "some" ? 3 : 1);
