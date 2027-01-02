// Boxes: a struct or sum that stores a value of itself inline has no finite size, so a
// field on every such cycle is behind a box, and no other field is.

import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { MirRule, VerifyContext } from "./verify-report.ts";

/** One stored part of a value. */
interface Part {
  readonly ty: TyId;
  readonly boxed: boolean;
}

/** Expects the types of the program to have their layouts. */
export function checkBoxes(cx: VerifyContext): void {
  const { facts, types, program } = cx;
  if (facts === null) return;
  const check = (rule: MirRule, what: string, where: string, owner: TyId, part: Part, ofSum: boolean) => {
    const recursive = facts.recursive(owner);
    if (part.boxed) {
      if (!recursive || !reaches(cx, part.ty, owner, { boxes: true, sums: true })) cx.report(rule, `the field "${where}" is boxed and stores no value of its own ${what}`);
    } else if (recursive && reaches(cx, part.ty, owner, { boxes: false, sums: ofSum })) {
      cx.report(rule, `the field "${where}" stores a value of its own ${what} and is not boxed`);
    }
  };
  for (const { shape, name, fields } of program.types.structs.values()) {
    // A cycle that runs through a sum is reported at the field of the sum.
    for (const field of fields) check("struct-boxed", "struct", `${name}.${field.name}`, types.object(shape), field, false);
  }
  for (const { id, name, variants } of program.types.sums) {
    for (const variant of variants) for (const field of variant.fields) check("sum-boxed", "sum", `${name}::${variant.name}.${field.name}`, types.sum(id), field, true);
  }
}

/** Whether a value of the type `from` holds one of the type `target` inline, entering boxes and sums as `through` says. */
function reaches(cx: VerifyContext, from: TyId, target: TyId, through: { readonly boxes: boolean; readonly sums: boolean }): boolean {
  const seen = new Set([from]);
  // The iteration visits the entries that are added while it runs.
  for (const ty of seen) {
    if (ty === target) return true;
    if (!through.sums && cx.types.get(ty).kind === "sum") continue;
    for (const part of partsOf(cx, ty)) if (through.boxes || !part.boxed) seen.add(part.ty);
  }
  return false;
}

/** What a value stores inline or behind a box. The elements of an array are neither. */
function partsOf({ types, program }: VerifyContext, id: TyId): readonly Part[] {
  const inline = (...tys: readonly TyId[]): readonly Part[] => tys.map((ty) => ({ ty, boxed: false }));
  const ty = types.get(id);
  switch (ty.kind) {
    case "object":
      return program.types.structs.get(ty.shape).fields;
    case "sum":
      return program.types.sums.get(ty.def).variants.flatMap((variant) => variant.fields);
    case "union":
      return inline(...types.unionDef(ty.def).variants.map(({ shape }) => types.object(shape)));
    case "newtype":
      return inline(types.newtype(ty.def).base);
    case "option":
      return inline(ty.inner);
    case "fixed":
      return inline(ty.elem);
    case "tuple":
      return inline(...ty.elems);
    case "cap": {
      const elem = types.elementType(ty.inner);
      return elem === undefined ? [] : inline(elem);
    }
    case "error":
    case "never":
    case "unit":
    case "null":
    case "bool":
    case "int":
    case "usize":
    case "float":
    case "str":
    case "enum":
    case "array":
    case "fn":
    case "cell":
    case "view":
    case "noderef":
    case "task":
    case "param":
    case "unitref":
    case "instance":
    case "unitdata":
      return [];
    default:
      return unreachable(ty, "type");
  }
}
