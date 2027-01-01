/**
 * The value of a static against its type. A `scalar` is a constant of the type. An
 * `aggregate` lists the parts an `AggregateKind` of the same type has, in its order:
 *
 * - a struct, tuple, fixed array, array or capacity buffer: `variant` is null and the
 *   items are the fields or elements;
 * - a union: `variant` names the member and the one item is the member's struct;
 * - a sum: `variant` names the variant and the items are its fields;
 * - a present option: `variant` is "some" and the one item is the value. An absent one is
 *   the scalar `none`;
 * - a newtype: `variant` is null and the one item is the value.
 */

import type { TyId } from "../support/ids.ts";
import type { ConstTree, MirStatic } from "./nodes.ts";
import { unionMember } from "./place.ts";
import { constProblem } from "./verify-const.ts";
import type { VerifyContext } from "./verify-report.ts";

export function checkStatics(cx: VerifyContext): void {
  for (const def of cx.program.statics) {
    const problem = staticProblem(cx, def);
    if (problem !== null) cx.report("static-type", `the static "${def.name}": ${problem}`);
  }
}

function staticProblem(cx: VerifyContext, { ty, value }: MirStatic): string | null {
  if (value.kind === "const") return treeProblem(cx, value.value, ty);
  const kind = cx.types.get(ty);
  const isBytes = kind.kind === "array" && kind.elem === cx.types.u8;
  return isBytes ? null : `the bytes of a file have the type ${cx.show(cx.types.array(cx.types.u8))}, not ${cx.show(ty)}`;
}

/** What is wrong with the first part that does not fit; null when all do. */
function treeProblem(cx: VerifyContext, tree: ConstTree, ty: TyId): string | null {
  if (tree.kind === "scalar") return constProblem(cx, tree.value, ty);
  const parts = partsOf(cx, ty, tree.variant, tree.items.length);
  if (typeof parts === "string") return parts;
  if (parts.length !== tree.items.length) return `a value of the type ${cx.show(ty)} has ${parts.length} parts, not ${tree.items.length}`;
  for (const [i, part] of parts.entries()) {
    // The two lists have one length.
    const problem = treeProblem(cx, tree.items[i] as ConstTree, part);
    if (problem !== null) return problem;
  }
  return null;
}

/** The types of the parts of an aggregate, or why the type has no such aggregate. `count` is the number of elements of an array. */
function partsOf(cx: VerifyContext, id: TyId, variant: string | null, count: number): readonly TyId[] | string {
  const { types, program } = cx;
  const nominal = program.types;
  const ty = types.get(id);
  const plain = (parts: readonly TyId[]) => (variant === null ? parts : `a value of the type ${cx.show(id)} has no variant "${variant}"`);
  const repeated = (elem: TyId, length: number) => Array.from({ length }, () => elem);
  const named = (parts: readonly TyId[] | undefined) => parts ?? `${cx.show(id)} has ${variant === null ? "a variant, and none is named" : `no variant "${variant}"`}`;
  if (ty.kind === "object") return plain(nominal.structs.get(ty.shape).fields.map((field) => field.ty));
  if (ty.kind === "tuple") return plain(ty.elems);
  if (ty.kind === "fixed") return plain(repeated(ty.elem, ty.len));
  if (ty.kind === "newtype") return plain([types.newtype(ty.def).base]);
  if (ty.kind === "option") return named(variant === "some" ? [ty.inner] : undefined);
  if (ty.kind === "union") {
    const member = variant === null ? undefined : unionMember(types, nominal, ty.def, variant);
    return named(member && [member]);
  }
  if (ty.kind === "sum") return named(nominal.sums.get(ty.def).variants.find(({ name }) => name === variant)?.fields.map((field) => field.ty));
  const elem = types.elementType(id);
  if (elem === undefined) return `a value of the type ${cx.show(id)} has no parts`;
  if (ty.kind === "cap" && count > ty.capacity) return `${count} elements in a buffer of the type ${cx.show(id)}`;
  return plain(repeated(elem, count));
}
