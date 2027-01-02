// Conditions and truthiness.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import { unreachable } from "../../support/assert.ts";
import { isInteger } from "../../types/ty.ts";
import type { LiteralValue } from "../../types/keys.ts";
import type { FnContext } from "./context.ts";
import { lowerWide } from "./exprs.ts";
import { chain, withEitherAbsence } from "./absence.ts";
import { intrinsic, isInert, negate, presentType } from "./exprs-kit.ts";
import { type Reader, readerOf } from "./reread.ts";

/** The condition of an `if`, a loop, `?:` or `!`: a `bool`, for a value of any type its truthiness. */
export function lowerCondition(cx: FnContext, node: ts.Expression): HirExpr {
  if (ts.isParenthesizedExpression(node)) return lowerCondition(cx, node.expression);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return negate(cx, lowerCondition(cx, node.operand));
  if (ts.isBinaryExpression(node)) {
    const { kind } = node.operatorToken;
    if (kind === ts.SyntaxKind.AmpersandAmpersandToken || kind === ts.SyntaxKind.BarBarToken) {
      const left = lowerCondition(cx, node.left);
      const right = lowerCondition(cx, node.right);
      return cx.hir.expr("logical", { op: kind === ts.SyntaxKind.BarBarToken ? "or" : "and", left, right }, cx.types.bool, cx.span(node));
    }
  }
  return truthiness(cx, lowerWide(cx, node), node);
}

/** Whether JavaScript takes `value` for true. A value that is tested in more than one way is stored first. */
export function truthiness(cx: FnContext, value: HirExpr, at: ts.Node): HirExpr {
  const { types, hir } = cx;
  const { span } = value;
  const ty = types.get(value.ty);
  const constant = (result: boolean): HirExpr => (isInert(value) ? hir.bool(result, span) : hir.expr("seq", { stmts: [hir.exprStmt(value)], value: hir.bool(result, span) }, types.bool, span));
  switch (ty.kind) {
    case "bool":
    case "error":
      return value;
    case "never":
      return hir.coerce("from-never", value, types.bool);
    case "unit":
    case "null":
      return constant(false);
    case "option": {
      if (isAlwaysTrue(cx, presentType(cx, value.ty))) return hir.unary("isSome", withEitherAbsence(cx, value), span);
      const tested = chain(cx, value, (present) => truthiness(cx, present, at), span);
      return tested.ty === types.error ? tested : hir.expr("logical", { op: "coalesce", left: tested, right: hir.bool(false, span) }, types.bool, span);
    }
    case "str":
      return hir.binary("ne", value, hir.str("", span), span);
    case "cap":
      return ty.inner === types.str ? truthiness(cx, hir.coerce("cap-to-plain", value, types.str), at) : constant(true);
    case "newtype":
      return truthiness(cx, hir.coerce("newtype-unwrap", value, types.newtype(ty.def).base), at);
    case "int":
    case "usize":
      return hir.binary("ne", value, hir.int(0n, value.ty, span), span);
    case "float":
      return readTwice(cx, value, (read) => {
        const isNumber = negate(cx, intrinsic(cx, "num.isNaN", [read()], types.bool, span));
        return hir.expr("logical", { op: "and", left: hir.binary("ne", read(), hir.float(0, value.ty, span), span), right: isNumber }, types.bool, span);
      });
    case "enum": {
      const falsy = types.enumDef(ty.def).variants.filter(isFalsy);
      if (falsy.length === 0) return constant(true);
      if (falsy.length === types.enumDef(ty.def).variants.length) return constant(false);
      const differs = (read: Reader, variant: LiteralValue): HirExpr => hir.binary("ne", read(), hir.enumLit(ty.def, variant, span), span);
      const [first] = falsy;
      if (falsy.length === 1 && first !== undefined) return differs(() => value, first);
      return readTwice(cx, value, (read) => falsy.map((variant) => differs(read, variant)).reduce((left, right) => hir.expr("logical", { op: "and", left, right }, types.bool, span)));
    }
    case "param":
      return cx.unsupported(at, `a condition of type ${cx.program.typeText(value.ty)}`, "compare the value, for example `value !== undefined`");
    case "array":
    case "fixed":
    case "tuple":
    case "object":
    case "union":
    case "fn":
    case "cell":
    case "view":
    case "noderef":
    case "task":
    case "sum":
    case "unitref":
    case "instance":
    case "unitdata":
      return constant(true);
    default:
      return unreachable(ty, "type");
  }
}

function isFalsy(value: LiteralValue): boolean {
  return value === false || value === 0 || value === "";
}

/** Whether every value of the type is an object for JavaScript, or a string or number that counts as true. */
function isAlwaysTrue(cx: FnContext, ty: HirExpr["ty"]): boolean {
  const { types } = cx;
  const found = types.get(ty);
  if (found.kind === "enum") return !types.enumDef(found.def).variants.some(isFalsy);
  if (found.kind === "cap") return found.inner !== types.str;
  return !(found.kind === "bool" || found.kind === "str" || found.kind === "float" || found.kind === "newtype" || found.kind === "param" || found.kind === "error" || isInteger(found));
}

/** `build` reads the value more than once, and nothing runs in between. */
export function readTwice(cx: FnContext, value: HirExpr, build: (read: Reader) => HirExpr): HirExpr {
  return cx.sequence(value.span, () => build(readerOf(cx, value, true)));
}
