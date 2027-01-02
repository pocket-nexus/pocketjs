// Reads nodes by the shape of their values and not by their kind, so that a test can say
// whether the code that goes by kind forgets a part.

import type { HirExpr } from "../../../microts/compiler/hir/nodes.ts";

/** An expression is the only value of HIR with these three fields. */
export function isExpr(value: unknown): value is HirExpr {
  return typeof value === "object" && value !== null && "id" in value && "ty" in value && "span" in value && "kind" in value;
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The expressions below `value` with no expression in between. `value` itself is not one of them. */
export function directExprs(value: unknown): HirExpr[] {
  const parts: readonly unknown[] = Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : [];
  return parts.flatMap((part) => (isExpr(part) ? [part] : directExprs(part)));
}

/** Every expression below `value`. */
export function nestedExprs(value: unknown): HirExpr[] {
  return directExprs(value).flatMap((expr) => [expr, ...nestedExprs(expr)]);
}
