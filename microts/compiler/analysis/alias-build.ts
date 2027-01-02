// HIR of one function → the graph of operations on objects (`alias-ops.ts`): statements
// and control flow. Conditions, expressions, assignments, calls and library operations are
// in `alias-build-{conditions,exprs,assign,calls,intrinsics}.ts`.

import type { HirBlock, HirExpr, HirFnDef, HirForOfStmt, HirForStmt, HirProgram, HirStmt, HirSwitchStmt } from "../hir/nodes.ts";
import { assert, bug, unreachable } from "../support/assert.ts";
import type { DefId, ExprId, LocalId, TyId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { TypeInterner } from "../types/interner.ts";
import { isInteger } from "../types/ty.ts";
import { choose, lowerCondition } from "./alias-build-conditions.ts";
import type { Mark } from "./alias-marks.ts";
import { baseOf, type ModuleName } from "./alias-modules.ts";
import type { Block, Body, IndexExpr, Op, Ref, RefStep } from "./alias-ops.ts";
import type { PathSpace } from "./alias-path-space.ts";
import type { Root } from "./alias-paths.ts";
import { lowerExpr } from "./alias-build-exprs.ts";
import { indexValue, valueNow } from "./alias-build-positions.ts";
import type { ClosureFacts } from "./closure-facts.ts";

/** `isMarked`: the graph gets the marks of `alias-marks.ts`. */
export function buildBody(program: HirProgram, paths: PathSpace, closures: ClosureFacts, def: HirFnDef, isAssigned: (local: LocalId) => boolean, isMarked: boolean, moduleNames: ReadonlyMap<DefId, ModuleName>): Body {
  const b = new Builder(program, paths, closures, def, isAssigned, isMarked, moduleNames);
  b.statements(def.body.stmts);
  b.jump(b.exit);
  return { def: def.id, blocks: b.blocks, exit: b.exit, owners: b.owners, shared: b.shared };
}

/** Where `break` and `continue` lead. */
interface Target {
  readonly labels: readonly string[];
  readonly breakTo: number;
  readonly continueTo: number | null;
  /** An unlabelled `break` leaves it: false for a labelled statement that is not a loop or a `switch`. */
  readonly breaks: boolean;
}

/** An inline lambda whose body is being built: its `return` stores the value and leaves. */
interface InlineCall {
  readonly to: number;
  readonly result: LocalId | null;
}

export class Builder {
  readonly types: TypeInterner;
  readonly blocks: Block[] = [];
  readonly owners = new Set<DefId>();
  readonly shared = new Set<Root>();
  readonly exit: number;
  private current: Block | null;
  private targets: Target[] = [];
  private pendingLabels: string[] = [];
  private inline: InlineCall | null = null;
  /** The function or inline lambda whose code is being built. */
  private owner: DefId;

  constructor(
    readonly program: HirProgram,
    readonly paths: PathSpace,
    readonly closures: ClosureFacts,
    readonly def: HirFnDef,
    /** Some code assigns the variable after its initialisation. */
    readonly isAssigned: (local: LocalId) => boolean,
    readonly isMarked: boolean,
    private readonly moduleNames: ReadonlyMap<DefId, ModuleName>,
  ) {
    this.owner = def.id;
    this.types = paths.types;
    this.owners.add(def.id);
    this.current = this.blockAt(this.newBlock());
    this.exit = this.newBlock();
  }

  // Blocks

  newBlock(loopHead = false): number {
    return this.blocks.push({ ops: [], successors: [], loopHead }) - 1;
  }

  private blockAt(index: number): Block {
    return this.blocks[index] ?? bug(`block ${index} does not exist`);
  }

  emit(op: Op): void {
    if ("local" in op && this.closures.isPromoted(op.local)) this.shared.add(this.rootOf(op.local));
    this.current?.ops.push(op);
  }

  mark(mark: Mark, span: Span): void {
    if (this.isMarked) this.emit({ kind: "mark", span, mark, owner: this.owner });
  }

  /** Ends the current block. What follows is unreachable until `enter`. */
  jump(...targets: readonly number[]): void {
    if (this.current !== null) for (const target of targets) if (!this.current.successors.includes(target)) this.current.successors.push(target);
    this.current = null;
  }

  enter(block: number): void {
    assert(this.current === null, "the current block has no end");
    this.current = this.blockAt(block);
  }

  /** Runs each alternative from the current point and continues after all of them. */
  branch(...alternatives: readonly (() => void)[]): void {
    const starts = alternatives.map(() => this.newBlock());
    const end = this.newBlock();
    this.jump(...starts);
    alternatives.forEach((build, i) => {
      this.enter(starts[i] ?? bug("a branch has no block"));
      build();
      this.jump(end);
    });
    this.enter(end);
  }

  /** `body` runs any number of times, also zero. It can leave the loop with a jump to the block it gets. */
  loop(body: (end: number) => void): void {
    const head = this.newBlock(true);
    const start = this.newBlock();
    const end = this.newBlock();
    this.jump(head);
    this.enter(head);
    this.jump(start, end);
    this.enter(start);
    body(end);
    this.jump(head);
    this.enter(end);
  }

  // Names

  holdsObjects(ty: TyId): boolean {
    return this.paths.holdsObjects(ty);
  }

  isPosition(ty: TyId): boolean {
    const at = this.types.get(ty);
    return isInteger(at) || at.kind === "enum";
  }

  temporary(ty: TyId): LocalId {
    return this.paths.temporary(ty);
  }

  rootOf(local: LocalId): Root {
    return this.paths.roots.ofLocal(this.closures.isPromoted(local) ? "cell" : "local", local);
  }

  refTo(root: Root, steps: readonly RefStep[] = [], exprs: readonly ExprId[] = []): Ref {
    if (root.kind !== "local") this.shared.add(root);
    const named = root.kind === "global" ? this.moduleNames.get(root.def) : undefined;
    if (named !== undefined) this.shared.add(this.paths.roots.global(baseOf(this.moduleNames, named.place)));
    return { root, steps, lifted: false, conversion: "none", exprs };
  }

  local(local: LocalId): Ref {
    return this.refTo(this.rootOf(local));
  }

  /** A temporary that holds a new object, or none at all. */
  fresh(ty: TyId, span: Span): Ref {
    const local = this.temporary(ty);
    this.emit({ kind: "fresh", span, local });
    return this.local(local);
  }

  // Statements

  statements(stmts: readonly HirStmt[]): void {
    for (const stmt of stmts) this.statement(stmt);
  }

  block(block: HirBlock): void {
    this.statements(block.stmts);
  }

  private statement(stmt: HirStmt): void {
    const labels = this.pendingLabels;
    this.pendingLabels = [];
    switch (stmt.kind) {
      case "let":
        return this.declare(stmt.local, stmt.init, stmt.span);
      case "globalInit": {
        if (this.closures.staticGlobal(stmt.def) !== null) return;
        const src = lowerExpr(this, stmt.value);
        const dst = this.refTo(this.paths.roots.global(stmt.def));
        if (this.moduleNames.has(stmt.def) && src !== null) {
          this.paths.nameModulePlace(stmt.def, { ...src, exprs: [] });
          return this.emit({ kind: "read", span: stmt.span, place: { ...src, steps: [...src.steps, { kind: "presence" }], exprs: [] } });
        }
        return this.emit({ kind: "store", span: stmt.span, dst, src, origin: "initialised", scalar: !this.holdsObjects(stmt.value.ty), fill: false, init: true });
      }
      case "expr":
        lowerExpr(this, stmt.expr);
        return;
      case "if": {
        const { else: otherwise } = stmt;
        return choose(
          this,
          stmt.cond,
          () => this.block(stmt.then),
          () => (otherwise === null ? undefined : this.block(otherwise)),
        );
      }
      case "while":
        return this.repeat(labels, (head, body, step, end) => {
          this.enter(head);
          lowerCondition(this, stmt.cond, body, end);
          this.enter(body);
          this.block(stmt.body);
          this.jump(step);
          this.enter(step);
        });
      case "doWhile":
        return this.repeat(labels, (head, body, step, end) => {
          this.enter(head);
          this.jump(body);
          this.enter(body);
          this.block(stmt.body);
          this.jump(step);
          this.enter(step);
          lowerCondition(this, stmt.cond, head, end);
        });
      case "for":
        return this.forLoop(stmt, labels);
      case "forOf":
        return this.forOf(stmt, labels);
      case "switch":
        return this.switch(stmt, labels);
      case "break":
      case "continue":
        return this.jumpOut(stmt.kind, stmt.label);
      case "return":
        return this.return(stmt.value, stmt.span);
      case "throw":
        lowerExpr(this, stmt.value);
        // A trap ends the program: no path continues and nothing is read afterwards.
        this.jump();
        return;
      case "block":
        return this.block(stmt.block);
      case "labeled":
        return this.labeled(stmt.label, stmt.body, labels);
      default:
        return unreachable(stmt, "HIR statement");
    }
  }

  private declare(local: LocalId, init: HirExpr | null, span: Span): void {
    if (this.closures.staticLocal(local) !== null) return;
    this.initialise(local, init, span);
    this.mark({ kind: "declare", local, value: init, isPayload: false }, span);
  }

  private initialise(local: LocalId, init: HirExpr | null, span: Span): void {
    const ty = this.paths.localType(local);
    if (init === null) return this.emit({ kind: "fresh", span, local });
    this.initialiseWith(local, ty, init, span);
    if (init.kind === "index" && !this.isAssigned(local)) this.emit({ kind: "element", span, local, position: indexValue(this, init.index) });
  }

  private initialiseWith(local: LocalId, ty: TyId, init: HirExpr, span: Span): void {
    if (this.holdsObjects(ty)) {
      const src = lowerExpr(this, init);
      return this.emit(src === null ? { kind: "fresh", span, local } : { kind: "bind", span, local, src });
    }
    lowerExpr(this, init);
    if (!this.isPosition(ty)) return;
    const value = valueNow(this, init);
    this.emit(this.closures.isPromoted(local) ? { kind: "store", span, dst: this.local(local), src: null, origin: "initialised", scalar: true, fill: false, init: true, number: value } : { kind: "setIndex", span, local, value });
  }

  setIndex(local: LocalId, value: IndexExpr, span: Span): void {
    this.emit({ kind: "setIndex", span, local, value });
  }

  private repeat(labels: readonly string[], build: (head: number, body: number, step: number, end: number) => void): void {
    const head = this.newBlock(true);
    const body = this.newBlock();
    const step = this.newBlock();
    const end = this.newBlock();
    this.jump(head);
    this.targets.push({ labels, breakTo: end, continueTo: step, breaks: true });
    build(head, body, step, end);
    this.targets.pop();
    this.jump(head);
    this.enter(end);
  }

  private forLoop(stmt: HirForStmt, labels: readonly string[]): void {
    this.statements(stmt.init);
    this.repeat(labels, (head, body, step, end) => {
      this.enter(head);
      if (stmt.cond === null) this.jump(body);
      else lowerCondition(this, stmt.cond, body, end);
      this.enter(body);
      this.block(stmt.body);
      this.jump(step);
      this.enter(step);
      if (stmt.step !== null) lowerExpr(this, stmt.step);
    });
  }

  private forOf(stmt: HirForOfStmt, labels: readonly string[]): void {
    const { span } = stmt.iterable;
    const elements = this.iterate(stmt.iterable, span);
    this.repeat(labels, (head, body, step, end) => {
      this.enter(head);
      elements.test();
      this.jump(body, end);
      this.enter(body);
      if (this.holdsObjects(this.paths.localType(stmt.binder))) this.emit({ kind: "bind", span: this.program.locals.get(stmt.binder).span, local: stmt.binder, src: elements.current });
      else this.emit({ kind: "fresh", span, local: stmt.binder });
      this.mark({ kind: "declare", local: stmt.binder, value: null, isPayload: false }, span);
      this.block(stmt.body);
      this.jump(step);
      this.enter(step);
      elements.advance();
    });
  }

  /**
   * The elements of an array in order, one per round of a loop. The array is named once; its
   * length is read before every round, and the counter tells the elements of two rounds apart.
   */
  iterate(array: HirExpr, span: Span, backwards = false): Elements {
    const held = this.temporary(array.ty);
    const counter = this.temporary(this.types.i32);
    const place = lowerExpr(this, array) ?? this.fresh(array.ty, span);
    this.emit({ kind: "hold", span, local: held, place });
    const ref = this.local(held);
    this.setIndex(counter, backwards ? { kind: "unknown" } : { kind: "affine", base: null, offset: 0 }, span);
    const current: Ref = { ...ref, steps: [{ kind: "elem", index: { kind: "affine", base: counter, offset: 0 } }] };
    // What a round uses of an object is read where it is used; a number or a string is read by the loop.
    const isScalar = !this.holdsObjects(this.types.elementType(this.paths.strip(array.ty)) ?? bug("a loop runs over an array"));
    return {
      array: ref,
      counter: { kind: "affine", base: counter, offset: 0 },
      current,
      test: () => {
        this.emit({ kind: "read", span, place: { ...ref, steps: [{ kind: "length" }] } });
        if (isScalar) this.emit({ kind: "read", span, place: current });
      },
      advance: () => this.setIndex(counter, { kind: "affine", base: counter, offset: backwards ? -1 : 1 }, span),
    };
  }

  private switch(stmt: HirSwitchStmt, labels: readonly string[]): void {
    lowerExpr(this, stmt.scrutinee);
    const end = this.newBlock();
    const bodies = stmt.clauses.map(() => this.newBlock());
    this.select(stmt, bodies, end);
    this.targets.push({ labels, breakTo: end, continueTo: null, breaks: true });
    stmt.clauses.forEach((clause, i) => {
      this.enter(bodies[i] ?? bug("a clause has no block"));
      this.block(clause.body);
      this.jump(clause.fallsThrough ? (bodies[i + 1] ?? end) : end);
    });
    this.targets.pop();
    this.enter(end);
  }

  /** Leads to the clause that is selected, or to the end when none is. */
  private select(stmt: HirSwitchStmt, bodies: readonly number[], end: number): void {
    const { scrutinee, clauses } = stmt;
    const labels = clauses.flatMap(({ tests }) => tests);
    const hasDefault = stmt.exhaustive || clauses.some((clause) => clause.isDefault);
    const edges = clauses.flatMap(({ tests, isDefault }, i) => {
      const to = bodies[i] ?? bug("a clause has no block");
      const selected = { to, mark: { kind: "case", scrutinee, labels: tests, holds: true } } as const;
      const other = { to, mark: { kind: "case", scrutinee, labels, holds: false } } as const;
      return isDefault ? [...(tests.length === 0 ? [] : [selected]), other] : [selected];
    });
    this.jumpMarked([...edges, ...(hasDefault && bodies.length > 0 ? [] : [{ to: end, mark: { kind: "case", scrutinee, labels, holds: false } } as const])], scrutinee.span);
  }

  /** Ends the block with one of several jumps, each with what is known when it is taken. */
  jumpMarked(edges: readonly { readonly to: number; readonly mark: Mark; readonly known?: Op | null }[], span: Span): void {
    const starts = edges.map(({ to, known = null }) => (this.isMarked || known !== null ? this.newBlock() : to));
    this.jump(...starts);
    edges.forEach(({ to, mark, known = null }, i) => {
      const start = starts[i] ?? bug("an edge has no block");
      if (start === to) return;
      this.enter(start);
      if (known !== null) this.emit(known);
      this.mark(mark, span);
      this.jump(to);
    });
  }

  private labeled(label: string, body: HirStmt, outer: readonly string[]): void {
    const labels = [...outer, label];
    const isLoop = body.kind === "while" || body.kind === "doWhile" || body.kind === "for" || body.kind === "forOf";
    if (isLoop || body.kind === "labeled" || body.kind === "switch") {
      this.pendingLabels = labels;
      return this.statement(body);
    }
    const end = this.newBlock();
    this.targets.push({ labels, breakTo: end, continueTo: null, breaks: false });
    this.statement(body);
    this.targets.pop();
    this.jump(end);
    this.enter(end);
  }

  private jumpOut(kind: "break" | "continue", label: string | null): void {
    const target = this.targets.findLast(({ labels, breaks, continueTo }) => (label !== null ? labels.includes(label) : kind === "break" ? breaks : continueTo !== null));
    const to = kind === "break" ? target?.breakTo : target?.continueTo;
    this.jump(to ?? bug(`a ${kind} has no target`));
  }

  private return(value: HirExpr | null, span: Span): void {
    const { inline } = this;
    if (inline !== null) {
      const src = value === null ? null : lowerExpr(this, value);
      if (inline.result !== null) {
        this.emit(src === null ? { kind: "fresh", span, local: inline.result } : { kind: "copy", span: value?.span ?? span, local: inline.result, src, origin: "returned", hasDefault: false });
      }
      return this.jump(inline.to);
    }
    if (value?.kind === "cond" && this.holdsObjects(value.ty)) {
      // Each branch returns: both can name the same kind of place, or one can be absent.
      choose(
        this,
        value.cond,
        () => this.return(value.then, span),
        () => this.return(value.else, span),
      );
      return this.jump();
    }
    const absent = value !== null && value.kind === "literal" && (value.value.kind === "none" || value.value.kind === "null");
    // `null` inside an option of `undefined` is a present value: the function gives no place.
    const isInner = value !== null && value.kind === "coerce" && value.how === "some" && value.value.kind === "literal" && this.holdsObjects(value.ty);
    const src = value === null ? null : isInner ? this.fresh(value.ty, value.span) : lowerExpr(this, value);
    this.emit({ kind: "return", span: value?.span ?? span, src: absent ? null : src, absent });
    this.jump(this.exit);
  }

  /** Runs the body of an inline lambda. `result` receives what it returns. */
  inlined(def: HirFnDef, result: LocalId | null): void {
    this.owners.add(def.id);
    const end = this.newBlock();
    const outer = { inline: this.inline, targets: this.targets, labels: this.pendingLabels, owner: this.owner };
    this.inline = { to: end, result };
    this.targets = [];
    this.pendingLabels = [];
    this.owner = def.id;
    this.mark({ kind: "enter", def: def.id }, def.span);
    this.statements(def.body.stmts);
    this.jump(end);
    this.inline = outer.inline;
    this.targets = outer.targets;
    this.pendingLabels = outer.labels;
    this.owner = outer.owner;
    this.enter(end);
  }
}

export interface Elements {
  readonly array: Ref;
  /** The position of the current element. */
  readonly counter: IndexExpr;
  readonly current: Ref;
  test(): void;
  advance(): void;
}
