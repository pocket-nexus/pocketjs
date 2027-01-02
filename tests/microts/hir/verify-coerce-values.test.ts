// What a conversion does to a value. A coercion changes how a value is stored and not what
// it is in JavaScript, so every value of the source type is one of the target type. A
// narrowing keeps the value too, so every value of the target type is one of the source type.

import { expect, test } from "bun:test";
import { findCoercion, findNarrowing } from "../../../microts/compiler/hir/verify.ts";
import { unreachable } from "../../../microts/compiler/support/assert.ts";
import type { ShapeId, TyId } from "../../../microts/compiler/support/ids.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { printTy } from "../../../microts/compiler/types/print.ts";
import { field, literals, object, optional, variant } from "../types/helpers.ts";

type Value = number | string | boolean | undefined | null | readonly Value[] | { readonly [name: string]: Value };

const t = new TypeInterner();

/** Some values of a type, with those at the ends of a range. Bounds of 64-bit types are left to the integer rules. */
function values(id: TyId): Value[] {
  const ty = t.get(id);
  switch (ty.kind) {
    case "never":
      return [];
    case "unit":
      return [undefined];
    case "null":
      return [null];
    case "bool":
      return [true, false];
    case "int": {
      const bits = Math.min(ty.bits, 53);
      return ty.signed ? [0, -(2 ** (bits - 1)), 2 ** (bits - 1) - 1] : [0, 2 ** bits - 1];
    }
    case "usize":
      return [0, 2 ** 32 - 1];
    case "float":
      return ty.bits === 32 ? [0.5, -2] : [0.5, 1e300];
    case "str":
      return ["", "a", "a longer text"];
    case "enum":
      return [...t.enumDef(ty.def).variants];
    case "newtype":
      return values(t.newtype(ty.def).base);
    case "cap":
      return values(ty.inner).filter((v) => !(typeof v === "string" || Array.isArray(v)) || v.length <= ty.capacity);
    case "option":
      return [ty.absent === "null" ? null : undefined, ...values(ty.inner)];
    case "array":
      return [[], ...values(ty.elem).map((v) => [v])];
    case "fixed":
      return values(ty.elem).map((v) => Array.from({ length: ty.len }, () => v));
    case "tuple":
      return combinations(ty.elems.map(values));
    case "object":
      return objects(ty.shape);
    case "union":
      return t.unionDef(ty.def).variants.flatMap((v) => objects(v.shape));
    default:
      throw new Error(`no values of ${ty.kind}`);
  }
}

function objects(shape: ShapeId): Value[] {
  const { fields } = t.shape(shape);
  const choices = fields.map((f) => (f.optional ? [undefined, ...values(f.ty)] : values(f.ty)));
  return combinations(choices).map((picked) => Object.fromEntries(fields.map((f, i) => [f.name, picked[i]])));
}

function combinations(choices: readonly (readonly Value[])[]): Value[][] {
  return choices.reduce<Value[][]>((done, next) => done.flatMap((head) => next.map((v) => [...head, v])), [[]]);
}

function isA(value: Value, id: TyId): boolean {
  const ty = t.get(id);
  const all = (elems: readonly TyId[]): boolean => Array.isArray(value) && value.length === elems.length && elems.every((elem, i) => isA(value[i], elem));
  switch (ty.kind) {
    case "never":
      return false;
    case "unit":
      return value === undefined;
    case "null":
      return value === null;
    case "bool":
      return typeof value === "boolean";
    case "int": {
      const [min, max] = ty.signed ? [-(2 ** (ty.bits - 1)), 2 ** (ty.bits - 1) - 1] : [0, 2 ** ty.bits - 1];
      return typeof value === "number" && Number.isInteger(value) && min <= value && value <= max;
    }
    case "usize":
      return typeof value === "number" && Number.isInteger(value) && value >= 0;
    case "float":
      return typeof value === "number" && (ty.bits === 64 || Math.abs(value) < 3.4e38);
    case "str":
      return typeof value === "string";
    case "enum":
      return t.enumDef(ty.def).variants.some((v) => v === value);
    case "newtype":
      return isA(value, t.newtype(ty.def).base);
    case "cap":
      // A longer value is cut when it is stored.
      return isA(value, ty.inner);
    case "option":
      return value === (ty.absent === "null" ? null : undefined) || isA(value, ty.inner);
    case "array":
      return Array.isArray(value) && value.every((v: Value) => isA(v, ty.elem));
    case "fixed":
      return all(Array.from({ length: ty.len }, () => ty.elem));
    case "tuple":
      return all(ty.elems);
    case "object":
      return isObject(value, ty.shape);
    case "union":
      return t.unionDef(ty.def).variants.some((v) => isObject(value, v.shape));
    case "error":
    case "param":
    case "fn":
    case "cell":
    case "view":
    case "noderef":
    case "task":
    case "sum":
    case "unitref":
    case "instance":
    case "unitdata":
      return false;
    default:
      return unreachable(ty, "type");
  }
}

function isObject(value: Value, shape: ShapeId): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const named = value as { readonly [name: string]: Value };
  return t.shape(shape).fields.every((f) => (f.optional && named[f.name] === undefined) || (f.name in named && isA(named[f.name], f.ty)));
}

/**
 * Types of every form that holds data, and containers of some of them. Every integer type
 * holds the numbers of the enum: `int-to-enum` admits others too, for code that no value
 * of the type reaches.
 */
function pool(): TyId[] {
  const { i32, str, bool, f64 } = t;
  const circle = variant(t, "circle", field("r", i32));
  const square = variant(t, "square", field("side", i32));
  const ring = variant(t, "circle", field("r", i32), optional("inner", i32));
  const scalars = [t.never, t.unit, t.null, bool, t.u8, i32, t.u32, t.i64, t.usize, t.f32, f64, str];
  const named = [literals(t, "a"), literals(t, "a", "b"), literals(t, 1, 255), literals(t, true), t.newtypeOf(t.internNewtype("Px", t.f32, "px")), t.cap(str, 4)];
  const objects = [
    object(t, []),
    object(t, [field("x", i32)]),
    object(t, [optional("x", i32)]),
    object(t, [field("x", t.option(i32))]),
    object(t, [field("x", f64), optional("y", str)]),
    object(t, [field("x", i32), field("y", i32)]),
    t.object(circle.shape),
    t.object(ring.shape),
  ];
  const unions = [[circle, square], [ring, square], [circle, square, variant(t, "label", field("text", str))]].map((members) => t.unionOf(t.internUnion("kind", members)));
  const tuples = [t.tuple([]), t.tuple([i32, str]), t.tuple([f64, str]), t.fixed(i32, 2), t.fixed(f64, 2), t.fixed(i32, 3)];
  const plain = [...scalars, ...named, ...objects, ...unions, ...tuples];
  return [...new Set([...plain, ...plain.map((ty) => t.option(ty)), ...plain.map((ty) => t.option(ty, "null")), ...plain.map((ty) => t.option(t.option(ty, "null"))), ...plain.map((ty) => t.array(ty))])];
}

const name = (ty: TyId): string => printTy(t, ty, { expand: true });

test("a coercion and a narrowing keep the value", () => {
  const types = pool();
  const wrong: string[] = [];
  let count = 0;
  for (const from of types) {
    for (const to of types) {
      const how = findCoercion(t, from, to);
      if (how !== null) {
        count++;
        if (!values(from).every((v) => isA(v, to))) wrong.push(`${how}: ${name(from)} → ${name(to)}`);
      }
      const narrowing = findNarrowing(t, from, to);
      if (narrowing !== null) {
        count++;
        if (!values(to).every((v) => isA(v, from))) wrong.push(`${narrowing}: ${name(from)} → ${name(to)}`);
      }
    }
  }
  expect(wrong).toEqual([]);
  expect(count).toBeGreaterThan(500);
});
