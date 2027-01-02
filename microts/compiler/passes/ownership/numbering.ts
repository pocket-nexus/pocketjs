/**
 * Which locals hold the same number, and which blocks an earlier test has ruled out.
 *
 *   let p = copy i                            p
 *   if not (p < length(xs)) { trap }          holds below
 *   let s = xs[p]
 *   let q = copy i                            q is p
 *   if q < length(xs) { xs[q] = "" }          the test before, so the other block never runs
 *   else { … }
 *
 * The lowering reads the position of an element anew for each access. Two places with
 * positions that are one number are one place, and the store above replaces what was read.
 *
 * A local that gets its value at its declaration and is not written again holds one number as
 * long as it is in scope. An operator gives one number for the same operands. What is read
 * from a place, and the length of an array, is the same number as before when no statement in
 * between writes the place: `Flow.mayWrite` answers that for the statement itself, for the
 * functions it calls, and for a loop for every statement in it. A test on a number holds for
 * the block behind it, and after the test where the other block does not go on.
 */

import { unreachable } from "../../support/assert.ts";
import type { MirLocalId } from "../../support/ids.ts";
import { indexLocals, samePlace } from "../../mir/dataflow-places.ts";
import type { MirBlock, MirStmt, Operand, Place, Rvalue } from "../../mir/nodes.ts";
import { noteLeft } from "../../mir/notes.ts";
import { forEachStmt } from "../../mir/visit.ts";
import { calleeOf } from "./access.ts";
import type { Storage } from "./alias.ts";
import { type OwnershipContext, rootLocal } from "./context.ts";
import type { Flow } from "./flow.ts";

/** What a place held when it was read. */
interface Held {
  readonly place: Place;
  readonly storage: Storage;
  /** The number is the length of the array at the place. */
  readonly isLength: boolean;
  readonly number: number;
  readonly depth: number;
  /** Calls since then. What a function and those it calls write is looked up when the place is read again. */
  readonly calls: MirStmt[];
}

/** Of what was read from places the last ones are remembered, so that the time is in proportion to the size of the body. */
const REMEMBERED = 32;

export class Numbering {
  /** For a local that holds the number of one declared before it, the first one that does. That one is in scope wherever the local is. */
  readonly same = new Map<MirLocalId, MirLocalId>();
  /** The blocks that start with a test that has had the other outcome. */
  readonly unreached = new Set<MirBlock>();

  private readonly written = new Set<MirLocalId>();
  private readonly numbers = new Map<MirLocalId, number>();
  private readonly expressions = new Map<string, number>();
  /** For the number of a negation the number it negates. */
  private readonly negated = new Map<number, number>();
  private next = 0;

  /** What holds in the block at hand ends with it. */
  private readonly holders = new Scoped<number, MirLocalId>();
  private readonly facts = new Scoped<number, boolean>();
  private held: Held[] = [];
  private depth = 0;

  constructor(
    private readonly cx: OwnershipContext,
    private readonly flow: Flow,
  ) {
    for (const stmt of flow.layout.statements) {
      for (const { storage, exclusive } of flow.accesses(stmt)) {
        const root = exclusive ? rootLocal(storage.place) : null;
        if (root !== null) this.written.add(root);
      }
    }
    this.block(flow.body.block);
  }

  private block({ stmts }: MirBlock): void {
    for (const stmt of stmts) this.stmt(stmt);
  }

  /** The block, with what holds at its start. */
  private inside(block: MirBlock, learn: () => void = () => {}): void {
    this.depth++;
    this.holders.open();
    this.facts.open();
    learn();
    this.block(block);
    this.facts.close();
    this.holders.close();
    this.depth--;
    this.held = this.held.filter(({ depth }) => depth <= this.depth);
  }

  private stmt(stmt: MirStmt): void {
    this.cx.work.count(1);
    if (stmt.kind === "let" && stmt.value !== null && this.isSettled(stmt.local)) this.declare(stmt.local, this.ofValue(stmt.value));
    this.forgetWritten([stmt]);
    switch (stmt.kind) {
      case "if":
        return this.branch(stmt);
      case "match":
        for (const { body } of stmt.arms) this.inside(body);
        return;
      case "loop":
      case "forRange":
      case "forEach":
      case "sortBy": {
        // A turn starts with what the turn before it has left.
        const all: MirStmt[] = [];
        if (this.held.length > 0) forEachStmt(stmt.body, (inner) => void all.push(inner));
        this.forgetWritten(all);
        return this.inside(stmt.body);
      }
      case "block":
        return this.inside(stmt.body);
      case "let":
      case "assign":
      case "eval":
      case "unwrap":
      case "break":
      case "continue":
      case "return":
      case "trap":
        return;
      case "note":
        return noteLeft();
      default:
        return unreachable(stmt, "statement");
    }
  }

  private branch({ cond, then, else: otherwise }: Extract<MirStmt, { readonly kind: "if" }>): void {
    const test = this.ofOperand(cond);
    const outcome = test === null ? null : this.outcomeOf(test);
    if (outcome === false) this.unreached.add(then);
    if (outcome === true && otherwise !== null) this.unreached.add(otherwise);
    this.inside(then, () => this.learn(test, true));
    if (otherwise !== null) this.inside(otherwise, () => this.learn(test, false));
    if (endsPath(then)) this.learn(test, false);
    else if (otherwise !== null && endsPath(otherwise)) this.learn(test, true);
  }

  private declare(local: MirLocalId, number: number | null): void {
    if (number === null) return;
    this.numbers.set(local, number);
    const first = this.holders.get(number);
    if (first === undefined) this.holders.set(number, local);
    else this.same.set(local, first);
  }

  /** The local has one value as long as it is in scope. */
  private isSettled(local: MirLocalId): boolean {
    const { binding, ty } = this.flow.body.fn.locals.get(local);
    return binding === "value" && !this.written.has(local) && this.cx.copyable(ty);
  }

  private ofLocal(local: MirLocalId): number {
    let number = this.numbers.get(local);
    if (number === undefined) this.numbers.set(local, (number = this.next++));
    if (this.holders.get(number) === undefined) this.holders.set(number, local);
    return number;
  }

  private ofOperand(operand: Operand): number | null {
    if (operand.kind === "const") {
      const { value, ty } = operand;
      return value.kind === "int" || value.kind === "bool" ? this.ofExpression(`const ${value.kind} ${value.value} ${ty}`) : null;
    }
    const { place } = operand;
    const root = rootLocal(place);
    if (root !== null && place.proj.length === 0 && this.isSettled(root)) return this.ofLocal(root);
    return this.cx.copyable(place.ty) ? this.ofPlace(place, false) : null;
  }

  private ofExpression(key: string): number {
    let number = this.expressions.get(key);
    if (number === undefined) this.expressions.set(key, (number = this.next++));
    return number;
  }

  private ofValue(value: Rvalue): number | null {
    switch (value.kind) {
      case "use":
        return this.ofOperand(value.value);
      case "unary": {
        const operand = this.ofOperand(value.value);
        if (operand === null) return null;
        const number = this.ofExpression(`${value.op} ${operand}`);
        if (value.op === "not") this.negated.set(number, operand);
        return number;
      }
      case "binary": {
        const [left, right] = [this.ofOperand(value.left), this.ofOperand(value.right)];
        return left === null || right === null ? null : this.ofExpression(`${value.op} ${left} ${right}`);
      }
      case "cast": {
        const operand = this.ofOperand(value.value);
        return operand === null ? null : this.ofExpression(`cast ${operand} ${value.to}`);
      }
      case "rt": {
        const [array] = value.args;
        if (value.op !== "seq.length" || array === undefined || array.kind === "const") return null;
        const length = this.ofPlace(array.place, true);
        // The program can ask for it in two types.
        return length === null ? null : this.ofExpression(`length ${length} ${value.ty}`);
      }
      case "aggregate":
      case "array":
      case "call":
      case "await":
      case "ref":
      case "take":
      case "replace":
      case "clone":
        return null;
      default:
        return unreachable(value, "rvalue");
    }
  }

  /** Null where the place is another one after an assignment to what selects it. */
  private ofPlace(place: Place, isLength: boolean): number | null {
    const storage = this.flow.aliases.resolve(place);
    if (storage.via.some((local) => this.flow.aliases.isBoundLater(local))) return null;
    // The items of loops and sorts are references, and each stands for one position while it is in scope.
    const isFixed = (local: MirLocalId) => this.flow.body.fn.locals.get(local).binding !== "value" || this.isSettled(local);
    if (![...indexLocals(place), ...indexLocals(storage.place)].every(isFixed)) return null;
    this.cx.work.count(this.held.length);
    const known = this.held.find((each) => each.isLength === isLength && samePlace(each.storage.place, storage.place));
    if (known !== undefined && !known.calls.some((call) => this.flow.mayWrite(call, storage, isLength))) {
      known.calls.length = 0;
      return known.number;
    }
    if (known !== undefined) this.held = this.held.filter((each) => each !== known);
    const number = this.next++;
    if (this.held.length === REMEMBERED) this.held.shift();
    this.held.push({ place, storage, isLength, number, depth: this.depth, calls: [] });
    return number;
  }

  private forgetWritten(stmts: readonly MirStmt[]): void {
    if (this.held.length === 0 || stmts.length === 0) return;
    this.cx.work.count(this.held.length * stmts.length);
    const calls = stmts.filter((stmt) => calleeOf(stmt) !== null);
    const others = stmts.filter((stmt) => calleeOf(stmt) === null);
    this.held = this.held.filter(({ storage, isLength }) => !others.some((stmt) => this.flow.mayWrite(stmt, storage, isLength)));
    for (const { calls: known } of this.held) known.push(...calls);
  }

  private outcomeOf(test: number): boolean | null {
    const inner = this.negated.get(test);
    if (inner === undefined) return this.facts.get(test) ?? null;
    const outcome = this.outcomeOf(inner);
    return outcome === null ? null : !outcome;
  }

  private learn(test: number | null, outcome: boolean): void {
    if (test === null) return;
    const inner = this.negated.get(test);
    if (inner !== undefined) this.learn(inner, !outcome);
    else if (this.facts.get(test) === undefined) this.facts.set(test, outcome);
  }
}

/** No execution comes to the end of the block. */
export function endsPath({ stmts }: MirBlock): boolean {
  const last = stmts.at(-1);
  if (last === undefined) return false;
  switch (last.kind) {
    case "return":
    case "trap":
    case "break":
    case "continue":
      return true;
    case "if":
      return last.else !== null && endsPath(last.then) && endsPath(last.else);
    case "block":
      return last.label === null && endsPath(last.body);
    // A match whose arms all end counts as going on, and so does a loop without a way out.
    case "match":
    case "loop":
    case "forRange":
    case "forEach":
    case "sortBy":
    case "let":
    case "assign":
    case "eval":
    case "unwrap":
      return false;
    case "note":
      return noteLeft();
    default:
      return unreachable(last, "statement");
  }
}

/** A map whose entries go with the block they were added in. */
class Scoped<K, V> {
  private readonly entries = new Map<K, V>();
  private readonly added: K[][] = [[]];

  get(key: K): V | undefined {
    return this.entries.get(key);
  }

  /** The key has no entry. */
  set(key: K, value: V): void {
    this.entries.set(key, value);
    this.added.at(-1)?.push(key);
  }

  open(): void {
    this.added.push([]);
  }

  close(): void {
    for (const key of this.added.pop() ?? []) this.entries.delete(key);
  }
}
