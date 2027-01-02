import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { MirNames } from "./print-names.ts";

/** The `Type` production of the grammar in print.ts. */
export function typeText(types: TypeInterner, names: MirNames, id: TyId): string {
  const text = (part: TyId) => typeText(types, names, part);
  const ty = types.get(id);
  switch (ty.kind) {
    case "error":
    case "never":
    case "unit":
    case "null":
    case "bool":
    case "usize":
    case "str":
    case "view":
    case "noderef":
    case "instance":
      return ty.kind;
    case "int":
      return `${ty.signed ? "i" : "u"}${ty.bits}`;
    case "float":
      return `f${ty.bits}`;
    case "enum":
      return names.enum(ty.def);
    case "newtype":
      return names.newtype(ty.def);
    case "object":
      return names.struct(ty.shape);
    case "union":
      return names.union(ty.def);
    case "sum":
      return names.sum(ty.def);
    case "array":
      return `[${text(ty.elem)}]`;
    case "fixed":
      return `[${text(ty.elem)}; ${ty.len}]`;
    case "tuple":
      return `(${ty.elems.map(text).join(", ")})`;
    case "option":
      return `${text(ty.inner)}?${ty.absent === "null" ? "null" : ""}`;
    case "cap":
      return `cap<${text(ty.inner)}, ${ty.capacity}>`;
    case "task":
      return `task<${text(ty.result)}>`;
    case "unitref":
      return `unitref<${names.unit(ty.unit)}>`;
    case "unitdata":
      return `unitdata<${names.unit(ty.unit)}>`;
    // The kinds below are not MIR types. They print so that a dump of a wrong program works.
    case "fn":
      return `${ty.async ? "async " : ""}fn<(${ty.params.map(text).join(", ")}), ${text(ty.ret)}>`;
    case "cell":
      return `cellref<${text(ty.inner)}, ${ty.access}, ${ty.flavor}>`;
    case "param":
      return `param<${ty.def}>`;
    default:
      return unreachable(ty, "type");
  }
}
