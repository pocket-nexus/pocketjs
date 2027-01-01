import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { HirExpr, HirLiteral, HirSwitchStmt } from "./nodes.ts";
import type { VerifyContext } from "./verify-context.ts";

/** Checks a switch whose scrutinee and labels have usable types. */
export function verifySwitch(cx: VerifyContext, stmt: HirSwitchStmt): void {
  const { scrutinee, clauses } = stmt;
  for (const clause of clauses) {
    for (const test of clause.tests) {
      cx.expr(test, "switch-test", constantOf(test) !== null, "a case label is a literal");
      cx.expr(test, "switch-test", test.ty === scrutinee.ty, `a case label has the type ${cx.tyText(scrutinee.ty)} of the operand`, test.ty);
    }
  }
  cx.stmt(stmt, "switch-default", clauses.filter((clause) => clause.isDefault).length <= 1, "a switch has at most one default clause");
  if (!stmt.exhaustive) return;

  const covered = new Set<Constant>();
  for (const clause of clauses) {
    for (const test of clause.tests) {
      const constant = constantOf(test);
      if (constant !== null) covered.add(constant);
    }
  }
  cx.stmt(stmt, "switch-exhaustive", covered.size === valueCount(cx, scrutinee.ty), "the labels of an exhaustive switch are all values of the type", scrutinee.ty);
}

/** The value of a label, such that equal labels of one type are one value. */
type Constant = string | number | bigint | boolean | undefined;

/**
 * Null for an expression that is no constant. A present value of an option has no literal
 * of its own: it is a literal under a `some` coercion.
 */
function constantOf(expr: HirExpr): Constant | null {
  if (expr.kind === "enumLit") return expr.variant;
  if (expr.kind === "literal") return literalValue(expr.value);
  return expr.kind === "coerce" && expr.how === "some" ? constantOf(expr.value) : null;
}

function literalValue(literal: HirLiteral): Constant {
  switch (literal.kind) {
    case "bool":
    case "int":
    case "float":
    case "str":
      return literal.value;
    case "unit":
    case "none":
      return undefined;
    default:
      return unreachable(literal, "literal");
  }
}

/** The number of values of a type, or null for a type whose values no list of labels covers. */
function valueCount(cx: VerifyContext, id: TyId): number | null {
  const ty = cx.q.get(id);
  switch (ty.kind) {
    case "bool":
      return 2;
    case "never":
      return 0;
    case "enum":
      return cx.types.enumDef(ty.def).variants.length;
    case "option": {
      const inner = valueCount(cx, ty.inner);
      return inner === null ? null : inner + 1;
    }
    default:
      return null;
  }
}
