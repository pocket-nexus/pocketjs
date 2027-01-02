import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { Ty } from "../types/ty.ts";
import type { MirConst } from "./nodes.ts";
import type { VerifyContext } from "./verify-report.ts";

/** Why a constant is not a value of a type; null when it is one. */
export function constProblem(cx: VerifyContext, value: MirConst, id: TyId): string | null {
  const ty = cx.types.get(id);
  const fits = constFits(cx, value, ty);
  if (fits) return null;
  const what = value.kind === "int" ? `the integer ${value.value}` : value.kind === "enum" ? `the variant ${value.variant}` : `a constant of the kind "${value.kind}"`;
  return `${what} is not a value of the type ${cx.show(id)}`;
}

function constFits(cx: VerifyContext, value: MirConst, ty: Ty): boolean {
  switch (value.kind) {
    case "bool":
    case "float":
    case "str":
      return ty.kind === value.kind;
    case "unit":
      return ty.kind === "unit" || ty.kind === "null";
    case "none":
      return ty.kind === "option";
    case "int":
      // The width of `usize` depends on the target; no target has more than 64 bits.
      if (ty.kind === "usize") return inRange(value.value, 64, false);
      return ty.kind === "int" && inRange(value.value, ty.bits, ty.signed);
    case "enum":
      return ty.kind === "enum" && cx.types.enumDef(ty.def).variants[value.variant] !== undefined;
    case "singleton":
      return ty.kind === "unitref" && cx.program.units.get(ty.unit).storage.kind === "singleton";
    default:
      return unreachable(value, "constant");
  }
}

function inRange(value: bigint, bits: number, signed: boolean): boolean {
  return value === (signed ? BigInt.asIntN(bits, value) : BigInt.asUintN(bits, value));
}
