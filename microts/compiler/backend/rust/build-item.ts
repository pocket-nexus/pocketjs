import type {
  AssocItem, Attr, Block, Bound, ConstItem, Expr, FieldDef, FnItem, FnParam, Generics, Item, ItemOf,
  Lit, MacroCall, Meta, Pattern, RustFile, SelfParam, TupleFieldDef, Type, TypeAliasItem, UseTree,
  Variant, VariantData, Visibility,
} from "./ast.ts";
import { pat, type PathLike, pathOf, toPath } from "./build.ts";

// Constructors for attributes and items; build.ts has those for everything inside them.

// ---------------------------------------------------------------- attributes

const word = (name: string): Meta => ({ kind: "word", path: pathOf(name) });
const metaList = (name: string, items: readonly (Meta | string)[]): Meta => ({
  kind: "list",
  path: pathOf(name),
  items: items.map((item) => (typeof item === "string" ? word(item) : item)),
});

/** `#[name]`, or `#[name(items)]`. */
export function attr(name: string, ...items: readonly (Meta | string)[]): Attr {
  return { kind: "meta", meta: items.length === 0 ? word(name) : metaList(name, items) };
}
export const meta = {
  list: (name: string, ...items: readonly (Meta | string)[]): Meta => metaList(name, items),
  value: (name: string, value: Lit): Meta => ({ kind: "value", path: pathOf(name), value }),
  lit: (value: Lit): Meta => ({ kind: "lit", value }),
} as const;
export const derive = (...traits: readonly string[]): Attr => attr("derive", ...traits);
export const doc = (text: string): Attr => ({ kind: "doc", text });

// ---------------------------------------------------------------- items

export interface ItemOptions {
  readonly vis?: Visibility;
  readonly attrs?: readonly Attr[];
}
export interface GenericItemOptions extends ItemOptions {
  readonly generics?: Generics;
}

const NO_GENERICS: Generics = { params: [], where: [] };
const base = (options: ItemOptions) => ({ attrs: options.attrs ?? [], vis: options.vis ?? "private" });
const genericBase = (options: GenericItemOptions) => ({ ...base(options), generics: options.generics ?? NO_GENERICS });

export function file(items: readonly Item[], attrs: readonly Attr[] = []): RustFile {
  return { attrs, items };
}

/** `a::b`, `a::*`, `a::b as c`. */
export function use(tree: UseTree | string, options: ItemOptions = {}): ItemOf<"use"> {
  return { kind: "use", ...base(options), tree: typeof tree === "string" ? useTree(tree) : tree };
}
export function useTree(text: string, alias: string | null = null): UseTree {
  const segments = text.split("::");
  return segments.at(-1) === "*"
    ? { kind: "glob", path: segments.slice(0, -1) }
    : { kind: "path", path: segments, alias };
}
export function useGroup(prefix: string, ...items: readonly (UseTree | string)[]): UseTree {
  return {
    kind: "group",
    path: prefix === "" ? [] : prefix.split("::"),
    items: items.map((item) => (typeof item === "string" ? useTree(item) : item)),
  };
}

/** `extern crate name;`, which a `no_std` crate needs for `alloc`. */
export function externCrate(name: string, options: ItemOptions = {}): ItemOf<"externCrate"> {
  return { kind: "externCrate", ...base(options), name };
}
export function mod(name: string, items: readonly Item[] | null, options: ItemOptions = {}): ItemOf<"mod"> {
  return { kind: "mod", ...base(options), name, items };
}

export function fieldDef(name: string, type: Type, options: ItemOptions = {}): FieldDef {
  return { ...base(options), name, ty: type };
}
export function tupleField(type: Type, options: ItemOptions = {}): TupleFieldDef {
  return { ...base(options), ty: type };
}
export const data = {
  unit: { kind: "unit" } satisfies VariantData,
  named: (...fields: readonly FieldDef[]): VariantData => ({ kind: "named", fields }),
  /** Fields of a tuple struct or variant; a bare type is a private field. */
  tuple: (...fields: readonly (Type | TupleFieldDef)[]): VariantData => ({
    kind: "tuple",
    fields: fields.map((f) => ("kind" in f ? tupleField(f) : f)),
  }),
} as const;

export function struct(name: string, body: VariantData, options: GenericItemOptions = {}): ItemOf<"struct"> {
  return { kind: "struct", ...genericBase(options), name, data: body };
}
export interface VariantOptions {
  readonly attrs?: readonly Attr[];
  readonly discriminant?: Expr;
}
export function variant(name: string, body: VariantData = data.unit, options: VariantOptions = {}): Variant {
  return { attrs: options.attrs ?? [], name, data: body, discriminant: options.discriminant ?? null };
}
export function enumItem(name: string, variants: readonly Variant[], options: GenericItemOptions = {}): ItemOf<"enum"> {
  return { kind: "enum", ...genericBase(options), name, variants };
}

/** An inherent impl. */
export function impl(self: Type, items: readonly AssocItem[], options: GenericItemOptions = {}): ItemOf<"impl"> {
  return { kind: "impl", ...genericBase(options), trait: null, self, items };
}
export function implTrait(
  trait: PathLike,
  self: Type,
  items: readonly AssocItem[],
  options: GenericItemOptions = {},
): ItemOf<"impl"> {
  return { ...impl(self, items, options), trait: toPath(trait) };
}
export interface TraitOptions extends GenericItemOptions {
  readonly supers?: readonly Bound[];
}
export function trait(name: string, items: readonly AssocItem[], options: TraitOptions = {}): ItemOf<"trait"> {
  return { kind: "trait", ...genericBase(options), name, supers: options.supers ?? [], items };
}

export interface FnOptions extends GenericItemOptions {
  readonly isConst?: boolean;
  readonly self?: SelfParam;
  readonly ret?: Type;
}
/** A function; `body: null` declares a trait method without a default. */
export function fn(name: string, params: readonly FnParam[], body: Block | null, options: FnOptions = {}): FnItem {
  return {
    kind: "fn",
    ...genericBase(options),
    isConst: options.isConst ?? false,
    name,
    self: options.self ?? null,
    params,
    ret: options.ret ?? null,
    body,
  };
}
export function fnParam(target: Pattern | string, type: Type): FnParam {
  return { pat: typeof target === "string" ? pat.bind(target) : target, ty: type };
}
export const self = {
  value: { kind: "value", mutable: false } satisfies SelfParam,
  valueMut: { kind: "value", mutable: true } satisfies SelfParam,
  ref: { kind: "ref", mutable: false, lifetime: null } satisfies SelfParam,
  refMut: { kind: "ref", mutable: true, lifetime: null } satisfies SelfParam,
} as const;

export function constItem(name: string, type: Type, value: Expr | null, options: ItemOptions = {}): ConstItem {
  return { kind: "const", ...base(options), name, ty: type, value };
}
export function staticItem(name: string, type: Type, value: Expr, options: ItemOptions = {}): ItemOf<"static"> {
  return { kind: "static", ...base(options), name, ty: type, value };
}
export function typeAlias(name: string, type: Type, options: GenericItemOptions = {}): TypeAliasItem {
  return { kind: "typeAlias", ...genericBase(options), name, bounds: [], ty: type };
}
/** `type Name: bounds;` in a trait. */
export function assocType(name: string, bounds: readonly Bound[] = [], options: GenericItemOptions = {}): TypeAliasItem {
  return { kind: "typeAlias", ...genericBase(options), name, bounds, ty: null };
}
export function macroItem(call: MacroCall, options: ItemOptions = {}): ItemOf<"macroItem"> {
  return { kind: "macroItem", ...base(options), call };
}
