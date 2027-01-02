// `typeof x === "…"`.
//
// A value has one type here, so the question is which absent value it can be: `typeof` of
// `null` is "object", and of every other value the name of its kind.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import type { TyId } from "../../support/ids.ts";
import { presentPart } from "../../types/absence.ts";
import { isNumeric } from "../../types/ty.ts";
import { type AbsenceTest, answeredByType, canBe, isOpen, testAbsence, withEitherAbsence } from "./absence.ts";
import type { FnContext } from "./context.ts";
import { lowerWide } from "./exprs.ts";
import { isError, isInert, negate, skipParens } from "./exprs-kit.ts";

type TypeName = "number" | "string" | "boolean" | "function" | "object";

/** The comparison as a `bool`. Null for operands that are no such comparison. */
export function lowerTypeTest(cx: FnContext, node: ts.BinaryExpression): HirExpr | null {
  const [left, right] = [skipParens(node.left), skipParens(node.right)];
  const [operand, name] = ts.isTypeOfExpression(left) ? [left.expression, right] : ts.isTypeOfExpression(right) ? [right.expression, left] : [null, null];
  if (operand === null || name === null || !ts.isStringLiteralLike(name)) return null;
  const value = withEitherAbsence(cx, lowerWide(cx, operand));
  if (isError(cx, value)) return value;
  return typeTest(cx, value, name.text, node);
}

function typeTest(cx: FnContext, value: HirExpr, name: string, node: ts.Node): HirExpr {
  const span = cx.span(node);
  if (name === "undefined") return tested(cx, value, "undefined", span);
  const own = typeName(cx, value.ty);
  if (own === null) return cx.unsupported(node, `a \`typeof\` of a value of type ${cx.program.typeText(value.ty)}`, "compare the value, for example `value !== undefined`");
  // `null` is an object for `typeof`, and every present value has the name of its type.
  const isNullObject = name === "object" && canBe(cx, value.ty, "null");
  if (own === name) return negate(cx, tested(cx, value, isNullObject ? "undefined" : "either", span));
  return isNullObject ? tested(cx, value, "null", span) : constant(cx, value, false);
}

/** The answer of the type, or the test of the value. */
export function tested(cx: FnContext, value: HirExpr, test: AbsenceTest, span: HirExpr["span"]): HirExpr {
  const answer = answeredByType(cx, value.ty, test);
  return answer === null ? testAbsence(cx, value, test, span) : constant(cx, value, answer);
}

/** A `bool` the type decides, after the effects of the operand. */
function constant(cx: FnContext, value: HirExpr, answer: boolean): HirExpr {
  const { hir, types } = cx;
  const result = hir.bool(answer, value.span);
  return isInert(value) ? result : hir.expr("seq", { stmts: [hir.exprStmt(value)], value: result }, types.bool, value.span);
}

/** What `typeof` yields for a present value of the type. Null where that differs between its values, or is not known here. */
function typeName(cx: FnContext, ty: TyId): TypeName | "none" | null {
  const { types } = cx;
  if (isOpen(cx, ty)) return null;
  const present = types.get(presentPart(types, ty));
  if (isNumeric(present)) return "number";
  switch (present.kind) {
    case "never":
      return "none";
    case "str":
      return "string";
    case "bool":
      return "boolean";
    case "fn":
      return "function";
    case "newtype":
      return typeName(cx, types.newtype(present.def).base);
    case "cap":
      return present.inner === types.str ? "string" : "object";
    case "enum": {
      const names = new Set(types.enumDef(present.def).variants.map((variant) => typeof variant));
      const [name] = names;
      return names.size === 1 && (name === "number" || name === "string" || name === "boolean") ? name : null;
    }
    case "array":
    case "fixed":
    case "tuple":
    case "object":
    case "union":
      return "object";
    default:
      // The remaining kinds are handles of a framework, whose JavaScript values are not fixed here.
      return null;
  }
}
