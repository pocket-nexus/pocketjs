// The rules of the phase "owned" and how a check reports a violation of one.

import type { FnId } from "../support/ids.ts";
import { OWNED_REPR, TypeFacts } from "../types/facts.ts";
import type { TypeInterner } from "../types/interner.ts";
import { isPlaceOnly } from "../types/ty.ts";
import type { MirFn, MirProgram, MirStmt } from "./nodes.ts";
import { printStmt } from "./print.ts";
import { rtOpInfo } from "./rtops.ts";
import { CallTouches } from "./verify-reach.ts";
import { sumFieldTypes } from "./verify-report.ts";

/** Each rule says what a program in the phase "owned" keeps to. The names are stable: tests and messages use them. */
export const OWNED_RULES = {
  "owned-mode": "the mode of an operand fits its type and its use: a value is copied when its type is bitwise copyable and moved otherwise, a reference is lent for reading or for writing as the use asks",
  "owned-move-source": "a value moves out of a local that holds it, and not out of an element, a reference, a capability or a static",
  "owned-use-after-move": "what has moved out of a place is not used before the place has a value again, and no part is stored in a value that has moved",
  "owned-live-reference": "while a reference is in use nothing writes, moves or exclusively borrows what it borrows, and nothing else uses what an exclusive one borrows",
  "owned-outlives": "what a reference local names by a binding after its declaration is in scope at every use the binding reaches",
  "owned-operands": "the references a statement uses together, and the capabilities it hands over, do not overlap where one is exclusive",
  "owned-clone-reason": "the reason of a copy holds where the copy is made",
  "owned-downcast": "no place contains a downcast",
  "owned-returned-reference": "a function that returns a reference returns one below the parameter or the capability it names, made from shared references alone",
} as const;

export type OwnedRule = keyof typeof OWNED_RULES;

export interface OwnedIssue {
  readonly rule: OwnedRule;
  readonly message: string;
  readonly fn: FnId;
  /** The first line of the statement. */
  readonly stmt: string;
}

export class OwnedContext {
  readonly issues: OwnedIssue[] = [];
  /** What the functions of the program touch. */
  readonly calls: CallTouches;
  private readonly facts: TypeFacts;

  constructor(
    readonly program: MirProgram,
    readonly types: TypeInterner,
  ) {
    this.calls = new CallTouches(program, rtOpInfo);
    this.facts = new TypeFacts(types, OWNED_REPR, { fields: (id) => sumFieldTypes(program, id) });
  }

  isCopy(ty: Parameters<TypeFacts["copy"]>[0]): boolean {
    return !isPlaceOnly(this.types.get(ty)) && this.facts.copy(ty);
  }

  report(rule: OwnedRule, message: string, fn: MirFn, stmt: MirStmt): void {
    const [line = ""] = printStmt(stmt, fn, this.program, this.types).split("\n");
    this.issues.push({ rule, message, fn: fn.id, stmt: line });
  }
}
