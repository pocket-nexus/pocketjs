// Optional parameters that the callee writes through: the convention they follow, and what
// stands for the payload of an absent argument.

import { rv } from "../mir/construct.ts";
import type { Operand } from "../mir/nodes.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { SumId, TyId } from "../support/ids.ts";
import { type ParamAbi, type Target, target } from "./binding.ts";
import type { FnCx } from "./context.ts";
import type { Shared } from "./shared.ts";

/**
 * How a parameter of the type is passed when the callee writes through it. An option is a
 * presence flag and the place of its payload. A payload type without values has no place:
 * such a parameter is always absent, and it is passed as the option it is.
 */
export function writtenAbi(shared: Shared, ty: TyId): ParamAbi {
  const option = shared.types.get(ty);
  if (option.kind !== "option") return { kind: "mut", ty };
  return isInhabited(shared, option.inner, new Set()) ? { kind: "optional", mode: "mut", flag: "value", ty, payload: option.inner } : { kind: "value", ty };
}

/** Whether the type has a value outside the sums in `open`. */
function isInhabited(shared: Shared, id: TyId, open: ReadonlySet<SumId>): boolean {
  const { types: t, b } = shared;
  const every = (parts: readonly TyId[], within = open) => parts.every((part) => isInhabited(shared, part, within));
  const ty = t.get(id);
  switch (ty.kind) {
    case "never":
      return false;
    case "object":
      return every(b.types.structs.get(ty.shape).fields.map((field) => field.ty));
    case "tuple":
      return every(ty.elems);
    case "fixed":
      return ty.len === 0 || every([ty.elem]);
    case "newtype":
      return every([t.newtype(ty.def).base]);
    case "union":
      return t.unionDef(ty.def).variants.some(({ shape }) => every([t.object(shape)]));
    case "sum": {
      if (open.has(ty.def)) return false;
      const within = new Set([...open, ty.def]);
      return b.types.sums.get(ty.def).variants.some(({ fields }) => every(fields.map((field) => field.ty), within));
    }
    case "unit":
    case "null":
    case "bool":
    case "int":
    case "usize":
    case "float":
    case "str":
    case "enum":
    case "array":
    case "option":
    case "fn":
    case "cell":
    case "cap":
    case "view":
    case "noderef":
    case "task":
    case "unitref":
    case "instance":
    case "unitdata":
    case "param":
    case "error":
      return true;
    default:
      return unreachable(ty, "type");
  }
}

/**
 * A local that holds some value of the type, for a parameter the callee does not read
 * because its presence flag is false. The value is the default of the type, and for a type
 * without a default the first variant of each sum.
 */
export function placeholder(cx: FnCx, ty: TyId): Target {
  return target(cx.f.local(cx.f.let(ty, placeholderValue(cx, ty, new Set()) ?? bug("a parameter has a type without values"), "absent")));
}

/** Null when the type has no value that avoids the sums in `open`. */
function placeholderValue(cx: FnCx, id: TyId, open: ReadonlySet<SumId>): ReturnType<typeof rv.use> | null {
  const { types: t, tys, b } = cx.shared;
  if (tys.facts.defaultable(id)) return rv.rt("val.default", [], id);
  const all = (parts: readonly TyId[], within = open): readonly Operand[] | null => {
    const built: Operand[] = [];
    for (const part of parts) {
      const value = placeholderValue(cx, part, within);
      if (value === null) return null;
      built.push(cx.temp(part, value));
    }
    return built;
  };
  const ty = t.get(id);
  switch (ty.kind) {
    case "object": {
      const { fields } = b.types.structs.get(ty.shape);
      const values = all(fields.map((field) => field.ty));
      return values && rv.struct(id, fields.map(({ name }, i) => [name, values[i] ?? bug("a field without a value")]));
    }
    case "tuple": {
      const values = all(ty.elems);
      return values && rv.tuple(id, values);
    }
    case "fixed": {
      const values = all(Array.from({ length: ty.len }, () => ty.elem));
      return values && rv.fixed(id, values);
    }
    case "newtype": {
      const [value] = all([t.newtype(ty.def).base]) ?? [];
      return value === undefined ? null : rv.newtype(id, value);
    }
    case "union": {
      const names = b.types.unions.get(ty.def).variantNames;
      for (const [i, { shape }] of t.unionDef(ty.def).variants.entries()) {
        const [value] = all([t.object(shape)]) ?? [];
        if (value !== undefined) return rv.union(id, names[i] ?? bug("a variant without a name"), value);
      }
      return null;
    }
    case "sum": {
      if (open.has(ty.def)) return null;
      const within = new Set([...open, ty.def]);
      // A variant without an environment costs least.
      const variants = [...b.types.sums.get(ty.def).variants].sort((a, b) => a.fields.length - b.fields.length);
      for (const { name, fields } of variants) {
        const values = all(fields.map((field) => field.ty), within);
        if (values !== null) return rv.sum(id, name, fields.map((field, i) => [field.name, values[i] ?? bug("a field without a value")]));
      }
      return null;
    }
    case "never":
    case "noderef":
    case "task":
    case "unitref":
    case "instance":
      return null;
    case "error":
    case "unit":
    case "null":
    case "bool":
    case "int":
    case "usize":
    case "float":
    case "str":
    case "enum":
    case "array":
    case "cap":
    case "option":
      return bug(`a type of the kind "${ty.kind}" has a default value`);
    case "fn":
    case "cell":
    case "view":
    case "param":
    case "unitdata":
      return bug(`a parameter has no type of the kind "${ty.kind}"`);
    default:
      return unreachable(ty, "type");
  }
}
