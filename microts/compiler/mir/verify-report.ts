// The rules of the MIR verifier and the record of a violation.

import { CompilerBug } from "../support/assert.ts";
import type { FnId, SumId, TyId } from "../support/ids.ts";
import { OWNED_REPR, TypeFacts } from "../types/facts.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { MirFn, MirProgram, MirStmt } from "./nodes.ts";
import { printStmt, printType } from "./print.ts";
import { rtOpInfo, type RtOp, type RtOpInfo } from "./rtops.ts";

/** Every rule by its id. Ids are stable: tests and callers that filter issues name them. */
export const MIR_RULES = {
  // Tables
  "table-id": "an entry of a table carries the id of its position",
  "dangling-id": "an id leads to an entry of its table",
  "unit-lexical": "a branch, row or slot unit names the unit whose source contains it, without a cycle; a module or component unit names none",
  "unit-link": "a unit has a link cell exactly when its lexical unit can have several instances, and every link cell is the link of its unit",
  "child-site": "the controller of a child site is a region reaction of the unit that holds the site",
  "unit-member": "a unit lists exactly the cells, reactions and tasks that name it",
  "cap-owner": "a capability and the unit, extern module or service it stands for name each other",
  "row-item-cell": "a cell of the kind rowItem is in a row unit",
  "reaction-state-cell": "a cell of the kind reactionState exists from the reactive lowering on and names a reaction of its unit",
  "derived-cell": "a memo or computed cell and the reaction that computes it belong together",
  "slot-fn": "a function in a table slot has the role and the signature of the slot",
  "refresh-fn": "a reaction has a refresh function only for the role memo and from the reactive lowering on",
  "dep-via": "the way to the cell of a dependency leads from the unit of the reaction to the unit of the cell",
  "dep-path": "each step of the path of a dependency fits the type it starts from",
  "ret-ref": "a function returns a reference in the phase owned only, into a ref parameter or a capability it lists",
  "fn-body": "a function has no body exactly when its role is extern",
  "extern-fn": "an extern function belongs to exactly one extern module",
  "duplicate-name": "the nominal types of one kind, the exports, and the members of one type have distinct names",
  // Types
  "type-kind": "a type is monomorphic and first-order",
  "type-layout": "a nominal type has a definition and a layout that fits it",
  "instance-type": "the type instance is that of a parameter of a dispatch entry, of the result of unit.erase and of the operand of unit.cast",
  "unitdata-type": "the type unitdata is that of a place at a unit instance and of a reference local, never of a value",
  "sum-boxed": "a field of a sum that stores a value of the same sum, other than in an array, is boxed",
  "input-event-sum": "at most one sum has the origin input-event",
  "view-value": "a value of the type view (warning)",
  // Structure
  "local-declaration": "a local is a parameter or is declared by exactly one statement",
  "local-scope": "a use of a local is inside the block of its declaration and after it",
  "uninitialized-local": "a local has a value on every path that reads it",
  label: "a label is declared once, and a jump names an enclosing statement of a fitting kind",
  "match-default": "a match has at most one default arm, and it is the last",
  "match-pattern": "a pattern fits the type of the scrutinee",
  "match-duplicate": "two patterns of a match select different values",
  "match-exhaustive": "the arms of an exhaustive match cover every value of the scrutinee's type",
  "match-bind": "a bind names a part its pattern has, and its local has the type of that part",
  "unwrap-pattern": "the pattern of an unwrap is some or a variant",
  "ref-binding": "a let declares a ref or mut local exactly when its value is a reference of that kind, and a reference is stored nowhere else",
  "sort-type": "a sort has an array or capacity buffer as its target, ref locals of the element type and a numeric result",
  "sort-target": "the body of a sort has no place that overlaps the target",
  "sort-result": "every path through the body of a sort ends at the end of the body with a result",
  "trap-message": "a trap has a message of the type str exactly for the reason throw",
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
  "rt-args": "a runtime operation has its number of operands",
  "rt-type": "the operands of a runtime operation have types it takes, and its result type follows from them",
  "mut-argument": "the argument for a mut parameter and a mut operand of a runtime operation is a place, in the mode borrowMut in the phase owned",
  "take-default": "the type of a place a take empties has a default value",
  "move-source": "a move starts from a local that holds its own value",
  "await-type": "the operands of a wait have the types it takes",
  "condition-type": "a condition is a bool",
  "loop-type": "the variables of a loop have the types the loop gives them",
  "value-type": "a value has the type of the local or place it is stored in",
  "not-writable": "a write goes to a mutable local, through a mut binding or to a cell; a ref local and a static are not written",
  "range-variable": "the body of a range loop does not write the loop variable",
  // Phases
  "phase-operand": "an operand has a mode exactly in the phase owned",
  "phase-rvalue": "an rvalue appears in its phases",
  "phase-place": "a place base appears in its phases",
  "phase-downcast": "no place contains a downcast in the phase owned",
  "phase-bind": "a match arm binds locals in the phase owned only",
  "phase-unwrap": "an unwrap exists in the phase owned only",
  "phase-async": "no function is async after the task lowering",
  "await-context": "an await is in an async function",
  "phase-task": "the task lowering, and no earlier pass, sets the state of a task",
  "phase-rt": "a runtime operation appears in its phases",
  "phase-entry": "the pass that generates an entry function has set its slot",
  // Capabilities
  /** Before the reactive lowering, tracking and notification have no operation in the body, so the scheduler is not among what a cell access needs. */
  capability:
    "a function lists each capability its body uses, once and in a sufficient mode; an access to a cell needs the capability of its unit, shared for a read and exclusive for a write, and before the reactive lowering it needs no other",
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
  /** `MirFn.caps` is filled. */
  readonly capabilities: boolean;
  private readonly typeFacts: TypeFacts;

  constructor(
    readonly program: MirProgram,
    readonly types: TypeInterner,
    options: VerifyOptions = {},
  ) {
    this.rtInfo = options.rtInfo ?? rtOpInfo;
    this.capabilities = options.capabilities ?? true;
    this.typeFacts = new TypeFacts(types, OWNED_REPR, { fields: (id) => sumFieldTypes(program, id) });
  }

  /** Null when a type of the program is malformed: the facts of such a type are not defined. */
  get facts(): TypeFacts | null {
    const malformed = this.has("type-kind") || this.has("type-layout") || this.has("unitdata-type");
    return malformed ? null : this.typeFacts;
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

/** The types of all fields of all variants of a sum. */
export function sumFieldTypes({ types }: MirProgram, id: SumId): readonly TyId[] {
  return types.sums.get(id).variants.flatMap((variant) => variant.fields.map((field) => field.ty));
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
