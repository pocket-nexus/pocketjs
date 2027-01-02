// Constructs the frontend accepts and the lowering has no code for. Each one stops the
// function that has it with `unsupported`; the program is rejected with one MT7090 per
// construct, at its source span. The calls of `unsupported` are the list of what is missing.

import type { HirExpr, HirStmt } from "../hir/nodes.ts";
import type { Diagnostics } from "../support/diag.ts";
import { NO_SPAN, type Span } from "../support/span.ts";

interface Gap {
  readonly what: string;
  /** Null: the place the lowering was at. */
  readonly span: Span | null;
}

export class NotImplemented extends Error {
  override readonly name = "NotImplemented";

  constructor(readonly gaps: readonly Gap[]) {
    super(gaps.map(({ what }) => `the lowering to MIR does not support ${what}`).join("; "));
  }

  /** The gaps without a span of their own are at `span`. */
  at(span: Span): NotImplemented {
    return new NotImplemented(this.gaps.map((gap) => ({ ...gap, span: gap.span ?? span })));
  }

  report(diagnostics: Diagnostics): void {
    for (const { what, span } of this.gaps) diagnostics.error("MT7090", span ?? NO_SPAN, `${what} is not implemented in this version`);
  }
}

/** Stops at a construct without a lowering. `span` is the construct; null: the statement that is lowered. */
export function unsupported(what: string, span: Span | null = null): never {
  throw new NotImplemented([{ what, span }]);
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
    case "await":
      return "`await`";
    case "binary":
    case "unary":
    case "logical":
    case "assign":
      return `the ${node.kind} operation "${node.op}"`;
    default:
      return `the operation "${node.kind}"`;
  }
}
