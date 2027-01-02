// Writes that no operand mode shows. Before the phase "owned" the argument for a `mut`
// parameter and the source of a loop with a "mut" item are plain reads: the parameter
// and the item say that the place is written.

import { unreachable } from "../support/assert.ts";
import type { MirFn, MirProgram, MirStmt, MirWait, Operand, Place, Rvalue } from "./nodes.ts";
import type { RtOp, RtOpInfo } from "./rtops.ts";
import { rvalueOf } from "./walk.ts";

type RtInfo = (op: RtOp) => RtOpInfo;

/** An operand that a callee or a runtime operation writes. */
export interface MutOperand {
  readonly operand: Operand;
  /** The name of the function or operation, and the position of the operand in its list. */
  readonly callee: string;
  readonly index: number;
}

export function mutOperands(program: MirProgram, value: Rvalue, rtInfo: RtInfo): readonly MutOperand[] {
  switch (value.kind) {
    case "call":
      return mutArguments(program.fns.get(value.fn), value.args);
    case "rt": {
      const { params, rest } = rtInfo(value.op);
      return value.args.flatMap((operand, index) => ((params[index] ?? rest) === "mut" ? [{ operand, callee: value.op, index }] : []));
    }
    case "await":
      return ofWait(program, value.wait);
    case "use":
    case "unary":
    case "binary":
    case "cast":
    case "aggregate":
    case "array":
    case "ref":
    case "take":
    case "replace":
    case "clone":
      return [];
    default:
      return unreachable(value, "rvalue");
  }
}

function ofWait(program: MirProgram, wait: MirWait): readonly MutOperand[] {
  switch (wait.kind) {
    case "until":
      return mutArguments(program.fns.get(wait.fn), wait.args);
    case "all":
    case "any":
      return wait.members.flatMap((member) => ofWait(program, member));
    case "frames":
    case "after":
    case "task":
    case "join":
    case "flush":
    case "animation":
    case "request":
      return [];
    default:
      return unreachable(wait, "wait");
  }
}

function mutArguments({ name, params, locals }: MirFn, args: readonly Operand[]): readonly MutOperand[] {
  return args.flatMap((operand, index) => {
    const param = params[index];
    // Nothing is written through an absent argument.
    const isAbsent = param !== undefined && locals.get(param).optional === true && operand.kind === "const";
    return param !== undefined && locals.get(param).binding === "mut" && !isAbsent ? [{ operand, callee: name, index }] : [];
  });
}

export interface ImplicitWrite {
  readonly place: Place;
  /** What writes the place, for messages. */
  readonly by: string;
}

/** The places a statement writes through a `read`. An operand `borrowMut` is a write of its own. */
export function implicitWrites(program: MirProgram, fn: MirFn, stmt: MirStmt, rtInfo: RtInfo): readonly ImplicitWrite[] {
  if (stmt.kind === "forEach") {
    const { source } = stmt;
    const written = fn.locals.get(stmt.item).binding === "mut" && source.kind === "read";
    return written ? [{ place: source.place, by: "a loop over mutable elements" }] : [];
  }
  const value = rvalueOf(stmt);
  if (value === null) return [];
  return mutOperands(program, value, rtInfo).flatMap(({ operand, callee }) => (operand.kind === "read" ? [{ place: operand.place, by: `"${callee}"` }] : []));
}
