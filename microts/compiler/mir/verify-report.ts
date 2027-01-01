// The rules of the MIR verifier and the record of a violation.

import { CompilerBug } from "../support/assert.ts";
import type { FnId, TyId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { MirFn, MirProgram, MirStmt } from "./nodes.ts";
import { printStmt, printType } from "./print.ts";
import { rtOpInfo, type RtOp, type RtOpInfo } from "./rtops.ts";

/** Every rule by its id. Ids are stable: tests and callers that filter issues name them. */
export const MIR_RULES = {
  // Tables
  "table-id": "an entry of a table carries the id of its position",
  "dangling-id": "an id leads to an entry of its table",
  "unit-tree": "units form a forest: a root is a module unit, and a parent lists its children",
  "unit-member": "a unit lists exactly the cells, reactions and tasks that name it",
  "cap-owner": "a capability and the unit, extern module or service it stands for name each other",
  "derived-cell": "a memo or computed cell and the reaction that computes it belong together",
  "slot-fn": "a function in a table slot has the role and the signature of the slot",
  "fn-body": "a function has no body exactly when its role is extern",
  "extern-fn": "an extern function belongs to exactly one extern module",
  "duplicate-name": "the nominal types of one kind, the exports, and the members of one type have distinct names",
  // Types
  "type-kind": "a type is monomorphic and first-order",
  "type-layout": "a nominal type has a definition and a layout that fits it",
  "view-value": "a value of the type view (warning)",
  // Structure
  "local-declaration": "a local is a parameter or is declared by exactly one statement",
  "local-scope": "a use of a local is inside the block of its declaration and after it",
  "uninitialized-local": "a local has a value on every path that reads it",
  label: "a label is declared once, and a jump names an enclosing statement of a fitting kind",
  "match-default": "a match has at most one default arm, and it is the last",
  "match-pattern": "a pattern fits the type of the scrutinee",
  "match-duplicate": "two patterns of a match select different values",
  "return-type": "a returned value has the return type",
  "missing-return": "control does not reach the end of a function that returns a value",
  // Typing
  "place-type": "a place is well formed and carries its type",
  "const-type": "a constant is a value of its type",
  "operator-type": "the operands of an operator have the types it takes",
  "cast-type": "a cast converts between numbers or from a numeric enum to an integer",
  "aggregate-type": "an aggregate has the fields of its type",
  "array-type": "the items of an array have its element type",
  "call-type": "the arguments of a call fit the parameters",
  "rt-args": "a runtime operation has its number of operands, and a place where it writes",
  "rt-type": "the operands of a runtime operation have types it takes, and its result type follows from them",
  "await-type": "the operands of a wait have the types it takes",
  "condition-type": "a condition is a bool",
  "loop-type": "the variables of a loop have the types the loop gives them",
  "value-type": "a value has the type of the local or place it is stored in",
  "not-writable": "a write goes to a mutable local or to a cell",
  // Phases
  "phase-operand": "an operand has a mode exactly in the phase owned",
  "phase-binding": "a reference binding exists in the phase owned only",
  "phase-rvalue": "an rvalue appears in its phases",
  "phase-place": "a place base appears in its phases",
  "phase-async": "no function is async after the task lowering",
  "await-context": "an await is in an async function",
  "phase-task": "the task lowering, and no earlier pass, sets the state of a task",
  "phase-rt": "a runtime operation appears in its phases",
  "phase-entry": "the pass that generates an entry function has set its slot",
  // Capabilities
  capability: "a function lists each capability its body uses, once and in a sufficient mode",
} as const;

export type MirRule = keyof typeof MIR_RULES;

export type IssueSeverity = "error" | "warning";

export interface MirIssue {
  readonly rule: MirRule;
  readonly severity: IssueSeverity;
  readonly message: string;
  /** Null for an issue of a program table. */
  readonly fn: FnId | null;
  /** The first line of the statement; null for an issue of a table or of a signature. */
  readonly stmt: string | null;
}

export interface VerifyOptions {
  /** False before the effect analysis has filled `MirFn.caps`: the rule "capability" does not apply. Default true. */
  readonly capabilities?: boolean;
  /** The description of a runtime operation. Default: the table of rtops.ts. */
  readonly rtInfo?: (op: RtOp) => RtOpInfo;
}

/** What every part of the verifier works on. */
export class VerifyContext {
  readonly issues: MirIssue[] = [];
  readonly rtInfo: (op: RtOp) => RtOpInfo;

  constructor(
    readonly program: MirProgram,
    readonly types: TypeInterner,
    options: VerifyOptions = {},
  ) {
    this.rtInfo = options.rtInfo ?? rtOpInfo;
  }

  report(rule: MirRule, message: string, fn: MirFn | null = null, stmt: MirStmt | null = null): void {
    this.issues.push({
      rule,
      severity: rule === "view-value" ? "warning" : "error",
      message,
      fn: fn?.id ?? null,
      stmt: fn === null || stmt === null ? null : this.headOf(fn, stmt),
    });
  }

  /** Whether `check` reports nothing. Later checks use this to skip what an earlier issue makes meaningless. */
  passes(check: () => void): boolean {
    const before = this.issues.length;
    check();
    return this.issues.length === before;
  }

  has(rule: MirRule): boolean {
    return this.issues.some((issue) => issue.rule === rule);
  }

  /** The text of a type, for messages. */
  show(ty: TyId): string {
    return printType(ty, this.program, this.types);
  }

  private headOf(fn: MirFn, stmt: MirStmt): string {
    const text = printDamaged(() => printStmt(stmt, fn, this.program, this.types));
    const end = text.indexOf("\n");
    return end < 0 ? text : text.slice(0, end);
  }
}

/** The text of a node of a program that may be malformed: the printer throws on a local outside the table. */
export function printDamaged(print: () => string): string {
  try {
    return print();
  } catch (e) {
    if (e instanceof CompilerBug) return `(not printable: ${e.message})`;
    throw e;
  }
}
