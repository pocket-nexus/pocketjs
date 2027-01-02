// The declarations of structs, enums, unions, newtypes and sums with their traits. Every
// type and field is public: the methods of `App` are, and their signatures name them.

import { bug, unreachable } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import type { LiteralValue } from "../../types/keys.ts";
import { expectKind } from "../../types/ty.ts";
import type { AssocItem, Attr, Block, Expr, Item, Pattern, Type } from "./ast.ts";
import { arm, binary, block, call, field, fieldPat, init, lit, macroCall, match, method, pat, path, ref, stmt, structLit, tuple, ty as rust } from "./build.ts";
import { attr, constItem, data, derive, enumItem, fieldDef, fn, fnParam, implTrait, macroItem, self, struct, tupleField, variant } from "./build-item.ts";
import { canonical } from "./emit-canon.ts";
import type { EmitContext } from "./emit-context.ts";
import { linkItems } from "./emit-links.ts";
import { fieldType, nominalName, valueType } from "./emit-types.ts";
import { RUNTIME } from "./runtime-abi.ts";
import { displayItem, lentType, literal, pushedUtf8, utf8Buffer } from "./text-forms.ts";

const PUB = { vis: "pub" } as const;
const SELF = path("self");
const OTHER = path("other");
const OUT = path("out");

/** Declares every type on record, those the declarations name in turn included, in table order. */
export function nominalItems(cx: EmitContext): readonly Item[] {
  const items = new Map<TyId, readonly Item[]>();
  const links: Item[] = [];
  // Each iteration visits what is added while it runs.
  for (const id of cx.nominal) items.set(id, declare(cx, id));
  for (const group of cx.linked) links.push(...linkItems(cx, group));
  for (const id of cx.nominal) if (!items.has(id)) bug("the links of a group name a type that no value has", { pass: "emit-rust" });
  return [...inTableOrder(cx).flatMap((id) => items.get(id) ?? []), ...links];
}

function inTableOrder(cx: EmitContext): readonly TyId[] {
  const { program, types } = cx;
  const { structs, enums, unions, newtypes, sums } = program.types;
  return [
    ...[...enums.keys()].map((id) => types.enumOf(id)),
    ...[...newtypes.keys()].map((id) => types.newtypeOf(id)),
    ...[...structs.keys()].map((id) => types.object(id)),
    ...[...unions.keys()].map((id) => types.unionOf(id)),
    ...[...sums].map(({ id }) => types.sum(id)),
    // No table lists the tuples: they follow in the order of their first mention.
    ...[...cx.nominal].filter((id) => types.get(id).kind === "tuple"),
  ];
}

function declare(cx: EmitContext, id: TyId): readonly Item[] {
  const ty = cx.types.get(id);
  switch (ty.kind) {
    case "enum":
      return new EnumDecl(cx, id).items();
    case "newtype":
      return newtypeItems(cx, id);
    case "object":
      return structItems(cx, id);
    case "union":
      return unionItems(cx, id);
    case "sum":
      return sumItems(cx, id);
    case "tuple":
      return wideTupleItems(cx, id);
    case "error":
    case "never":
    case "unit":
    case "null":
    case "bool":
    case "int":
    case "usize":
    case "float":
    case "str":
    case "array":
    case "fixed":
    case "option":
    case "cap":
    case "fn":
    case "cell":
    case "view":
    case "noderef":
    case "task":
    case "param":
    case "unitref":
    case "instance":
    case "unitdata":
      return bug(`a type of the kind "${ty.kind}" has no declaration`, { pass: "emit-rust" });
    default:
      return unreachable(ty, "type");
  }
}

/** `Clone` where the program clones a value, and `Copy` with it where the bits of a value are a copy. */
function derives(cx: EmitContext, id: TyId): readonly Attr[] {
  if (cx.copy(id)) return [derive("Clone", "Copy")];
  return cx.needs.has("clone", id) ? [derive("Clone")] : [];
}

// ---------------------------------------------------------------- the methods of the runtime traits

const jsEq = (body: Expr): AssocItem => fn("js_eq", [fnParam("other", rust.ref(rust.self))], block([], body), { self: self.ref, ret: rust.bool });
/** The comparison of an aggregate with parts: one place is one object, which equals itself whatever it holds. */
const sameOr = (equalParts: Expr): Expr => binary(call(RUNTIME.samePlace, SELF, OTHER), "||", equalParts);
const equalParts = (terms: readonly Expr[]): Expr => (terms.length === 0 ? lit.bool(true) : sameOr(conjunction(terms)));
const jsDefault = (body: Expr): AssocItem => fn("js_default", [], block([], body), { ret: rust.self });
const defaultValue = call(`${RUNTIME.jsDefault}::js_default`);
const equal = (left: Expr, right: Expr): Expr => call(RUNTIME.equals, left, right);

const canon = (body: Block): AssocItem => fn("canon", [fnParam("out", rust.refMut(utf8Buffer))], body, { self: self.ref });

const conjunction = (terms: readonly Expr[]): Expr => (terms.length === 0 ? lit.bool(true) : terms.reduce((all, term) => binary(all, "&&", term)));

// ---------------------------------------------------------------- enums

class EnumDecl {
  private readonly name: string;
  private readonly values: readonly LiteralValue[];
  private readonly variants: readonly string[];

  constructor(
    private readonly cx: EmitContext,
    private readonly id: TyId,
  ) {
    const { def } = expectKind(cx.types.get(id), "enum");
    this.name = nominalName(cx, id);
    this.values = cx.types.enumDef(def).variants;
    this.variants = this.values.map((_, i) => cx.names.enumVariant(def, i));
  }

  items(): readonly Item[] {
    const { cx, id, name, variants } = this;
    const numbers = enumIntegers(this.values);
    // A variant that stands for an integer has it as its discriminant, so a cast is an `as`.
    const wide = numbers?.some((value) => BigInt.asIntN(32, value) !== value) ?? false;
    const attrs = [derive("Clone", "Copy", "PartialEq"), ...(wide ? [attr("repr", "i64")] : [])];
    const decl = enumItem(name, variants.map((text, i) => variant(text, data.unit, numbers?.[i] === undefined ? {} : { discriminant: lit.int(numbers[i]) })), { ...PUB, attrs });
    const described = (["eq", "default", "display", "canon", "enum"] as const).some((trait) => cx.needs.has(trait, id));
    return described ? [decl, this.literals(), macroItem(macroCall(RUNTIME.jsEnumMacro, path(name)))] : [decl];
  }

  private literals(): Item {
    const { values, variants } = this;
    const nameOf = match(SELF, values.map((value, i) => arm(pat.path(`Self::${variants[i] ?? ""}`), literal(String(value), "lent"))));
    const items: AssocItem[] = [
      constItem("FIRST", rust.self, path(`Self::${variants[0] ?? ""}`)),
      fn("name", [], block([], nameOf), { self: self.value, ret: lentType("static") }),
    ];
    const texts = values.map((value) => typeof value === "string");
    if (texts.includes(false)) items.push(fn("is_string", [], block([], this.isString(texts)), { self: self.value, ret: rust.bool }));
    return implTrait(RUNTIME.jsEnum, rust.path(this.name), items);
  }

  private isString(texts: readonly boolean[]): Expr {
    if (!texts.includes(true)) return lit.bool(false);
    const strings = this.variants.filter((_, i) => texts[i]).map((name) => pat.path(`Self::${name}`));
    const [only] = strings;
    return macroCall("matches", SELF, { kind: "pat", pat: strings.length === 1 && only !== undefined ? only : pat.or(strings), guard: null });
  }
}

/** The values of an enum of integers; null when a variant is anything else. */
export function enumIntegers(values: readonly LiteralValue[]): readonly bigint[] | null {
  const numbers = values.flatMap((value) => (typeof value === "number" && Number.isSafeInteger(value) ? [BigInt(value)] : []));
  return numbers.length === values.length ? numbers : null;
}

// ---------------------------------------------------------------- structs and newtypes

function structItems(cx: EmitContext, id: TyId): readonly Item[] {
  const { shape } = expectKind(cx.types.get(id), "object");
  const { fields } = cx.program.types.structs.get(shape);
  const name = nominalName(cx, id);
  const names = fields.map((part) => cx.names.field(shape, part.name));
  const own = names.map((part) => field(SELF, part));
  const items: Item[] = [struct(name, data.named(fields.map((part, i) => fieldDef(names[i] ?? "", fieldType(cx, id, part), PUB))), { ...PUB, attrs: derives(cx, id) })];
  const implement = (trait: string, item: AssocItem) => void items.push(implTrait(trait, rust.path(name), [item]));
  if (cx.needs.has("eq", id)) implement(RUNTIME.jsEq, jsEq(equalParts(names.map((part, i) => equal(ref(own[i] ?? SELF), ref(field(OTHER, part)))))));
  if (cx.needs.has("default", id)) implement(RUNTIME.jsDefault, jsDefault(structLit("Self", names.map((part) => init(part, defaultValue)))));
  if (cx.needs.has("canon", id)) {
    // A private name is no property of the instance.
    const entries = fields.reduce<Expr>(
      (to, part, i) => (cx.types.isPrivate(shape, part.name) ? to : method(to, "field", literal(part.name, "harness"), canonical(cx, part.ty, ref(own[i] ?? SELF), cx.links.storage(id, part).kind !== "plain"))),
      call(`${RUNTIME.objectWriter}::new`),
    );
    const className = cx.types.className(shape);
    const head = className === null ? [] : [stmt(pushedUtf8(OUT, className))];
    implement(RUNTIME.canon, canon(block([...head, stmt(method(entries, "finish", OUT))])));
  }
  return items;
}

function newtypeItems(cx: EmitContext, id: TyId): readonly Item[] {
  const { base } = cx.types.newtype(expectKind(cx.types.get(id), "newtype").def);
  const name = nominalName(cx, id);
  const own = ref(field(SELF, 0));
  const items: Item[] = [struct(name, data.tuple(tupleField(valueType(cx, base), PUB)), { ...PUB, attrs: derives(cx, id) })];
  const implement = (trait: string, item: AssocItem) => void items.push(implTrait(trait, rust.path(name), [item]));
  if (cx.needs.has("eq", id)) implement(RUNTIME.jsEq, jsEq(equal(own, ref(field(OTHER, 0)))));
  if (cx.needs.has("default", id)) implement(RUNTIME.jsDefault, jsDefault(call("Self", defaultValue)));
  if (cx.needs.has("display", id)) items.push(displayItem(rust.path(name), { as: own }));
  if (cx.needs.has("canon", id)) implement(RUNTIME.canon, canon(block([stmt(call(`${RUNTIME.canon}::canon`, canonical(cx, base, own), OUT))])));
  return items;
}

/** A tuple longer than the traits of the runtime crate allow: a struct with the same elements. */
function wideTupleItems(cx: EmitContext, id: TyId): readonly Item[] {
  const { elems } = expectKind(cx.types.get(id), "tuple");
  const name = nominalName(cx, id);
  const own = elems.map((_, i) => ref(field(SELF, i)));
  const items: Item[] = [struct(name, data.tuple(...elems.map((elem) => tupleField(valueType(cx, elem), PUB))), { ...PUB, attrs: derives(cx, id) })];
  const implement = (trait: string, item: AssocItem) => void items.push(implTrait(trait, rust.path(name), [item]));
  if (cx.needs.has("eq", id)) implement(RUNTIME.jsEq, jsEq(equalParts(own.map((elem, i) => equal(elem, ref(field(OTHER, i)))))));
  if (cx.needs.has("default", id)) implement(RUNTIME.jsDefault, jsDefault(call("Self", ...elems.map(() => defaultValue))));
  if (cx.needs.has("display", id)) items.push(displayItem(rust.path(name), { joined: own }));
  if (cx.needs.has("canon", id)) {
    const writes = elems.flatMap((elem, i) => [pushedUtf8(OUT, i === 0 ? "[" : ","), call(`${RUNTIME.canon}::canon`, canonical(cx, elem, own[i] ?? SELF), OUT)]);
    implement(RUNTIME.canon, canon(block([...writes, pushedUtf8(OUT, "]")].map(stmt))));
  }
  return items;
}

// ---------------------------------------------------------------- unions and sums

/** A union is an enum whose variants hold the structs of the members. The discriminant is a field of those. */
function unionItems(cx: EmitContext, id: TyId): readonly Item[] {
  const { def } = expectKind(cx.types.get(id), "union");
  const members = cx.types.unionDef(def).variants.map(({ shape }) => cx.types.object(shape));
  const names = cx.program.types.unions.get(def).variantNames.map((name) => cx.names.union(def).variants.get(name) ?? name);
  const name = nominalName(cx, id);
  const items: Item[] = [enumItem(name, names.map((text, i) => variant(text, data.tuple(memberType(cx, members[i])))), { ...PUB, attrs: derives(cx, id) })];
  const implement = (trait: string, item: AssocItem) => void items.push(implTrait(trait, rust.path(name), [item]));
  if (cx.needs.has("eq", id)) {
    const same = names.map((text) => arm(pat.tuple(payload(text, "a"), payload(text, "b")), equal(path("a"), path("b"))));
    implement(RUNTIME.jsEq, jsEq(match(tuple(SELF, OTHER), [...same, arm(pat.wildcard, lit.bool(false))])));
  }
  if (cx.needs.has("default", id)) implement(RUNTIME.jsDefault, jsDefault(call(`Self::${names[0] ?? ""}`, defaultValue)));
  if (cx.needs.has("canon", id)) {
    const write = names.map((text) => arm(payload(text, "value"), call(`${RUNTIME.canon}::canon`, path("value"), OUT)));
    implement(RUNTIME.canon, canon(block([stmt(match(SELF, write))])));
  }
  return items;
}

function memberType(cx: EmitContext, member: TyId | undefined): Type {
  return valueType(cx, member ?? bug("a union has more variant names than members"));
}

const payload = (variantName: string, bind: string): Pattern => pat.tupleStruct(`Self::${variantName}`, pat.bind(bind));

function sumItems(cx: EmitContext, id: TyId): readonly Item[] {
  const { def } = expectKind(cx.types.get(id), "sum");
  const { variants } = cx.program.types.sums.get(def);
  const names = cx.names.sum(def);
  const name = nominalName(cx, id);
  const fieldName = (owner: string, part: string) => names.fields.get(owner)?.get(part) ?? part;
  const decls = variants.map(({ name: owner, fields }) =>
    variant(names.variants.get(owner) ?? owner, fields.length === 0 ? data.unit : data.named(fields.map((part) => fieldDef(fieldName(owner, part.name), fieldType(cx, id, part))))),
  );
  const items: Item[] = [enumItem(name, decls, { ...PUB, attrs: derives(cx, id) })];
  if (!cx.needs.has("eq", id)) return items;

  const same = variants.map(({ name: owner, fields }) => {
    const target = `Self::${names.variants.get(owner) ?? owner}`;
    if (fields.length === 0) return arm(pat.tuple(pat.path(target), pat.path(target)), lit.bool(true));
    const side = (prefix: string) => pat.struct(target, fields.map((part, i) => fieldPat(fieldName(owner, part.name), pat.bind(`${prefix}${i}`))));
    return arm(pat.tuple(side("a"), side("b")), conjunction(fields.map((_, i) => equal(path(`a${i}`), path(`b${i}`)))));
  });
  const arms = variants.length > 1 ? [...same, arm(pat.wildcard, lit.bool(false))] : same;
  items.push(implTrait(RUNTIME.jsEq, rust.path(name), [jsEq(sameOr(match(tuple(SELF, OTHER), arms)))]));
  return items;
}
