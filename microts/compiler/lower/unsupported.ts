import { bug } from "../support/assert.ts";
import type { HirExpr, HirStmt } from "../hir/nodes.ts";

/**
 * Stops at a construct the lowering has no code for. The frontend accepts the construct,
 * so this is a gap of the compiler and not a mistake in the program.
 */
export function unsupported(what: string): never {
  return bug(`the lowering to MIR does not support ${what}`, { pass: "lower" });
}

/** The name of a node in a message of `unsupported`. */
export function describeNode(node: HirExpr | HirStmt): string {
  switch (node.kind) {
    case "intrinsic":
      return `the intrinsic "${node.op}"`;
    case "coerce":
      return `the conversion "${node.how}"`;
    case "narrow":
      return `the narrowing "${node.how}"`;
    case "binary":
    case "unary":
    case "logical":
    case "assign":
      return `the ${node.kind} operation "${node.op}"`;
    default:
      return `a node of the kind "${node.kind}"`;
  }
}
