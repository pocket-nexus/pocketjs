import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { HirExpr, HirLiteral, HirSwitchStmt } from "./nodes.ts";
import type { VerifyContext } from "./verify-context.ts";

/** Checks a switch whose scrutinee and labels have usable types. */
export function verifySwitch(cx: VerifyContext, stmt: HirSwitchStmt): void {
  const { scrutinee, clauses } = stmt;
  cx.stmt(stmt, "switch-default", clauses.filter((clause) => clause.isDefault).length <= 1, "a switch has at most one default clause");
  const covered = new Set<Constant>();
  let comparable = true;
  for (const { tests } of clauses) {
    for (const test of tests) {
      const constant = constantOf(test);
      cx.expr(test, "switch-test", constant !== null, "a case label is a literal");
      cx.expr(test, "switch-test", test.ty === scrutinee.ty, `a case label has the type ${cx.tyText(scrutinee.ty)} of the operand`, test.ty);
      if (constant === null || test.ty !== scrutinee.ty) comparable = false;
      else covered.add(constant);
    }
  }
  // A label that is no value of the type says nothing about what is covered.
  if (!comparable) return;
  const count = valueCount(cx, scrutinee.ty);
  // No label can name a value of `never`, so the flag has no meaning there.
  if (count === 0) return;
  const complete = covered.size === count;
  const law = complete ? "a switch whose labels are all values of the type is exhaustive" : "the labels of an exhaustive switch are all values of the type";
  cx.stmt(stmt, "switch-exhaustive", stmt.exhaustive === complete, law, scrutinee.ty);
}

/** The value of a label, such that equal labels of one type are one value. */
type Constant = string | number | bigint | boolean | undefined | typeof NULL;

/** The label `null`. The JavaScript value `null` stands for an expression that is no constant. */
const NULL = Symbol("null");

/**
 * Null for an expression that is no constant. A present value of an option and a value of a
 * newtype have no literal of their own: it is a literal under a `some` or `newtype-wrap`
 * coercion.
 */
function constantOf(expr: HirExpr): Constant | null {
  if (expr.kind === "enumLit") return expr.variant;
  if (expr.kind === "literal") return literalValue(expr.value);
  return expr.kind === "coerce" && (expr.how === "some" || expr.how === "newtype-wrap") ? constantOf(expr.value) : null;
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
    case "null":
      return NULL;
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
    case "null":
      return 1;
    case "enum":
      return cx.types.enumDef(ty.def).variants.length;
    case "newtype":
      return valueCount(cx, cx.types.newtype(ty.def).base);
    case "option": {
      const inner = valueCount(cx, ty.inner);
      return inner === null ? null : inner + 1;
    }
    default:
      // Without a count the clauses need a `default`, so a kind that is missing here is reported and not accepted.
      return null;
  }
}
