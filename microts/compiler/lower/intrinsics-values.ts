// Operations on values of any type, and those of the host.

import { op, rv } from "../mir/construct.ts";
import type { Operand } from "../mir/nodes.ts";
import { bug } from "../support/assert.ts";
import type { StaticId, TyId } from "../support/ids.ts";
import { expectKind } from "../types/ty.ts";
import type { FnCx } from "./context.ts";
import { lowerEffect, lowerOperands } from "./expr.ts";
import { argAt, compute, direct, lowerArgs, rtValue } from "./intrinsics-args.ts";
import type { IntrinsicLowering } from "./intrinsics.ts";
import { making } from "./notes.ts";

/** A value of its own: the temporary has the value the place has now. */
const copy: IntrinsicLowering = (cx, expr) => compute(cx, lowerArgs(cx, expr, () => true), cx.ty(expr), ([value]) => making(cx, rv.use(value ?? bug("a copy of nothing")), "deep"));

/** The capacity is a part of the type. The argument is evaluated for what else it does. */
const capacity: IntrinsicLowering = (cx, expr) => {
  const value = argAt(expr, 0);
  lowerEffect(cx, value);
  return cx.f.i32(expectKind(cx.shared.types.get(cx.ty(value)), "cap").capacity);
};

/** The bytes of a file are in the program once, however often the source names the file. */
const embedBytes: IntrinsicLowering = (cx, expr) => {
  const path = argAt(expr, 0);
  if (path.kind !== "literal" || path.value.kind !== "str") return bug("the path of embedBytes is a literal");
  return op.read(cx.f.static(bytesOf(cx, path.value.value, cx.ty(expr))));
};

function bytesOf(cx: FnCx, path: string, ty: TyId): StaticId {
  const { b } = cx.shared;
  for (const [id, known] of b.statics.entries()) if (known.value.kind === "bytes" && known.value.path === path && known.ty === ty) return id;
  return b.addStatic({ name: path, ty, value: { kind: "bytes", path } });
}

/** `console.log(a, b)` prints the texts of the values with a space between two. */
const log: IntrinsicLowering = (cx, expr) => {
  const values = lowerOperands(cx, expr.args);
  const parts = values.flatMap((value, i) => (i === 0 ? [value] : [cx.f.str(" "), value]));
  return rtValue(cx, "host.log", parts, cx.shared.types.unit);
};

export const VALUES = {
  "val.copy": copy,
  "val.equals": direct("val.equals"),
  "val.capacity": capacity,
  "val.embedBytes": embedBytes,
} as const satisfies Readonly<Record<string, IntrinsicLowering>>;

export const HOST = {
  "host.log": log,
  "host.random": direct("host.random"),
  "host.now": direct("host.now"),
} as const satisfies Readonly<Record<string, IntrinsicLowering>>;
