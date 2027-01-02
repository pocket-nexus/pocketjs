// What the lowering rejects.
//
// Constructs the frontend accepts and the lowering has no code for: each one stops the
// function that has it with `unsupported`; the program is rejected with one MT7090 per
// construct, at its source span. The calls of `unsupported` are the list of what is missing.
//
// A function with too many instances stops the whole lowering (`InstanceLimit`).

import type { LimitProblem } from "../analysis/instance-limit.ts";
import type { HirExpr, HirStmt } from "../hir/nodes.ts";
import type { Diagnostics } from "../support/diag.ts";
import { bug } from "../support/assert.ts";
import type { Span } from "../support/span.ts";

interface Gap {
  readonly what: string;
  /** Null until the code that calls the lowering of a part adds the place it was at. */
  readonly span: Span | null;
}

/** A problem of the program that ends the lowering. */
export abstract class LoweringError extends Error {
  abstract report(diagnostics: Diagnostics): void;
}

export class InstanceLimit extends LoweringError {
  override readonly name = "InstanceLimit";

  constructor(private readonly problem: LimitProblem) {
    super(problem.message);
  }

  override report(diagnostics: Diagnostics): void {
    const { code, span, message, extra } = this.problem;
    diagnostics.error(code, span, message, extra);
  }
}

export class NotImplemented extends LoweringError {
  override readonly name = "NotImplemented";

  constructor(readonly gaps: readonly Gap[]) {
    super(gaps.map(({ what }) => `the lowering to MIR does not support ${what}`).join("; "));
  }

  /** The gaps without a span of their own are at `span`. */
  at(span: Span): NotImplemented {
    return new NotImplemented(this.gaps.map((gap) => ({ ...gap, span: gap.span ?? span })));
  }

  override report(diagnostics: Diagnostics): void {
    for (const { what, span } of this.gaps) diagnostics.error("MT7090", span ?? bug(`"${what}" is reported without a place`), `${what} is not implemented in this version`);
  }
}

/** Runs the lowering of what is at `span`. */
export function within<T>(span: Span, run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw error instanceof NotImplemented ? error.at(span) : error;
  }
}

/** Stops at a construct without a lowering. `span` is the construct; null: the statement or the definition that is lowered. */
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
      // The kind names the node where no part of it says more.
      return `the operation "${node.kind}"`;
  }
}
