// One statement while temporaries move into it. The steps of its evaluation are a linked
// list: to put an expression in the place of a variable evaluates the place the variable
// begins, and nothing else of the statement. The syntax tree keeps the variables until all
// of them are known, and is then built once.

import type { Block, Expr, Stmt } from "./ast.ts";
import { mapParts, type Mapper, mapStmt, variableOf } from "./rust-walk.ts";
import { type Access, type BodyFacts, carried, type Effects, Evaluation, type Hole, independent, isRead, passesStep, type Step } from "./shape-effects.ts";
import { givenText } from "./text-forms.ts";

/** A statement, or the value at the end of a block. */
export type Line = { readonly kind: "stmt"; readonly stmt: Stmt } | { readonly kind: "tail"; readonly expr: Expr };

interface Node {
  readonly step: Step;
  /** The step is no more than the name of a variable that is used once, which no other expression names. */
  readonly isQuiet: boolean;
  /** Every step up to this one is quiet. Known when a search has gone over them, and given up when one of them changes. */
  settled: boolean;
  /** Null for the node in front of the first step. */
  before: Node | null;
  after: Node | null;
}

/** The steps of a place that begins with a variable, its marks included. */
interface Span {
  readonly hole: Hole;
  readonly first: Node;
  last: Node;
}

export class Trace {
  private readonly filled = new Map<string, Expr>();
  /** In the order of the evaluation: the receiver of a method that writes it is found first and written last. */
  private readonly spans = new Map<string, Span[]>();
  /** In front of the first step. */
  private readonly start: Node = { step: { kind: "leave" }, isQuiet: true, settled: true, before: null, after: null };
  private last = this.start;
  /** How many steps nothing with an effect passes: jumps and blocks. */
  private barriers = 0;
  /** How many accesses do more than read. */
  private changes = 0;
  /** What the blocks of the statement access. */
  private inner: readonly Access[] | null = null;
  private readonly evaluation: () => Evaluation;

  /** `typed`: what stands around the block gives its value the type. */
  constructor(
    readonly line: Line,
    typed: boolean,
    private readonly facts: BodyFacts,
    uses: ReadonlyMap<string, number>,
  ) {
    this.evaluation = () => new Evaluation(facts, { uses, filled: this.filled });
    const evaluation = this.evaluation();
    if (line.kind === "tail") evaluation.tail(line.expr, typed);
    else evaluation.head(line.stmt);
    this.insert(evaluation.steps(), this.start);
  }

  /** Where the variable stands, or null for one the statement does not name outside its blocks. */
  hole(name: string): Hole | null {
    return this.spans.get(name)?.[0]?.hole ?? null;
  }

  /** Puts an expression in the place of a variable that `hole` finds. */
  fill(name: string, value: Expr): void {
    this.filled.set(name, value);
    for (const span of this.spans.get(name) ?? []) this.evaluateAgain(span);
  }

  private evaluateAgain(span: Span): void {
    const before = span.first.before ?? this.start;
    const { after } = span.last;
    for (let node: Node | null = span.first; node !== null && node !== after; node = node.after) {
      this.count(node.step, -1);
      if (node.step.kind === "enter") this.forget(node);
    }
    for (let node = after; node !== null && node.settled; node = node.after) node.settled = false;
    this.link(before, after);
    const evaluation = this.evaluation();
    evaluation.visit(span.hole.place, span.hole.at);
    this.insert(evaluation.steps(), before);
  }

  /** Whether an evaluation can change places with all that happens before a variable, or with the whole statement. */
  passes(own: Effects, hole: Hole | null): boolean {
    const isIdle = own.accesses.length === 0 && !own.calls && !own.stops && !own.stores && !own.leaks;
    if (isIdle && !own.jumps && own.nested.length === 0 && this.barriers === 0) return true;
    const start = hole === null ? this.last : (this.spans.get(hole.name)?.[0]?.first ?? this.last);
    let quiet: Node | null = start;
    let node: Node | null = start;
    for (; node !== null && !node.settled; node = node.before) {
      if (!node.isQuiet) quiet = null;
      if (!passesStep(own, node.step)) return false;
    }
    for (; quiet !== null && quiet !== node; quiet = quiet.before) quiet.settled = true;
    return true;
  }

  /** Nothing in the statement, its blocks included, is in the way of these accesses. */
  allows(own: readonly Access[]): boolean {
    const allowed = (access: Access) => own.every((each) => independent(each, access));
    if (!this.inside().every(allowed)) return false;
    if (this.changes === 0 && own.every(({ use }) => isRead(use))) return true;
    for (let node: Node | null = this.last; node !== null; node = node.before) if (node.step.kind === "access" && !allowed(node.step.access)) return false;
    return true;
  }

  /** The expression that stands at a variable. */
  seen(expr: Expr): Expr {
    return this.evaluation().seen(expr);
  }

  /** The statement with every expression in its place. */
  written(): Line {
    const { line, filled, facts } = this;
    if (filled.size === 0) return line;
    const map: Mapper = (expr) => {
      const value = filled.get(variableOf(expr) ?? "");
      if (value !== undefined) return map(value);
      const next = mapParts(expr, map);
      return next === expr ? expr : carried(facts, expr, withoutDetour(next));
    };
    return line.kind === "tail" ? { kind: "tail", expr: map(line.expr) } : { kind: "stmt", stmt: mapStmt(line.stmt, map) };
  }

  private inside(): readonly Access[] {
    if (this.inner !== null) return this.inner;
    const all = new Evaluation(this.facts);
    const parts: (Block | Expr)[] = [];
    for (let node = this.barriers === 0 ? null : this.last; node !== null; node = node.before) if (node.step.kind === "nested") parts.push(node.step.part);
    for (const part of parts) all.inside(part);
    return (this.inner = all.effects().accesses);
  }

  /** Puts steps behind a node. */
  private insert(steps: readonly Step[], behind: Node): void {
    const { after } = behind;
    const open: Span[] = [];
    let before = behind;
    for (const step of steps) {
      const isQuiet = step.kind === "enter" || step.kind === "leave" || (step.kind === "access" && step.access.via === undefined && step.access.path[0] === open.at(-1)?.hole.name);
      const node: Node = { step, isQuiet, settled: false, before, after: null };
      before.after = node;
      before = node;
      this.count(step, 1);
      if (step.kind === "nested") this.inner = null;
      if (step.kind === "enter") open.push({ hole: step.hole, first: node, last: node });
      const closed = step.kind === "leave" ? open.pop() : undefined;
      if (closed !== undefined) {
        closed.last = node;
        const known = this.spans.get(closed.hole.name);
        if (known === undefined) this.spans.set(closed.hole.name, [closed]);
        else known.push(closed);
      }
    }
    this.link(before, after);
  }

  private forget(node: Node): void {
    if (node.step.kind !== "enter") return;
    const { name } = node.step.hole;
    const others = (this.spans.get(name) ?? []).filter(({ first }) => first !== node);
    if (others.length > 0) this.spans.set(name, others);
    else this.spans.delete(name);
  }

  private link(before: Node, after: Node | null): void {
    before.after = after;
    if (after !== null) after.before = before;
    else this.last = before;
  }

  private count(step: Step, by: 1 | -1): void {
    if (step.kind === "jumps" || step.kind === "nested") this.barriers += by;
    if (step.kind === "access" && !isRead(step.access.use)) this.changes += by;
  }
}

/** Without a reference that is taken and followed at once. */
function withoutDetour(expr: Expr): Expr {
  switch (expr.kind) {
    case "unary":
      return expr.op === "*" && expr.expr.kind === "ref" ? expr.expr.expr : expr;
    case "field":
    case "tupleField":
    case "index":
      return expr.object.kind === "ref" ? { ...expr, object: referred(expr.object) } : expr;
    case "methodCall":
      return expr.receiver.kind === "ref" ? { ...expr, receiver: referred(expr.receiver) } : expr;
    case "ref": {
      if (expr.gives === "str") return givenText(expr.expr);
      const around = !expr.mutable && expr.expr.kind === "unary" && expr.expr.op === "*" && expr.expr.expr.kind === "ref" ? expr.expr.expr : null;
      return around === null ? expr : expr.gives === "value" ? around : { ...expr, expr: around.expr };
    }
    // No other expression follows a reference.
    default:
      return expr;
  }
}

/** What a reference, or a reference to one, was taken of. */
function referred(expr: Expr): Expr {
  return expr.kind === "ref" ? referred(expr.expr) : expr;
}
