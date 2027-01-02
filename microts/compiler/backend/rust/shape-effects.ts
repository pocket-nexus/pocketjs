// What the evaluation of an expression reads, writes and can stop at, in the order of its
// parts. A temporary moves to the place where it is used when what Rust evaluates in
// between does not notice: see `commute`.
//
// Accesses are told apart by the path of fields below a variable. To use a local that holds
// a reference is to use what it points into as well: the borrow lasts until then.

import { unreachable } from "../../support/assert.ts";
import type { Block, Cond, Expr, Pattern, Stmt } from "./ast.ts";
import { methodEffect } from "./rust-methods.ts";
import { variableOf } from "./rust-walk.ts";
import { bindingModes } from "./shape-binds.ts";
import { isTextCopy } from "./text-forms.ts";

/** What the emitter knows of a body and the syntax does not show. */
export interface BodyFacts {
  /** Places whose value is moved out: it is not bitwise copyable. */
  readonly moves: WeakSet<Expr>;
  /** Comparisons whose operands are always ordered, so that `<` is the negation of `>=`. */
  readonly ordered: WeakSet<Expr>;
  /** Calls that give a value and do nothing else: they do not stop the program, report to the host or write. */
  readonly plain: WeakSet<Expr>;
  /** Calls that change the length of a `Vec`, which has methods of its own for it. A buffer with a capacity is none. */
  readonly onVec: WeakSet<Expr>;
  readonly variables: Set<string>;
  /** Those without a name in the source. */
  readonly temporaries: Set<string>;
  /** The variables that are declared with `mut`. */
  readonly mutable: Set<string>;
  /** The variables of a text or an array type that hold a reference to the stored value, `&Text` or `&Vec<T>`, where others hold a `Str` or a slice. */
  readonly stored: Set<string>;
  /** The variables that hold a shared reference. */
  readonly shared: Set<string>;
  /** The variables that hold an exclusive reference: to pass one on lends what it names. */
  readonly exclusive: Set<string>;
  /** What the reference locals point into: see `recordOrigins`. A parameter points to nothing the body can name. */
  readonly origins: Map<string, readonly Access[]>;
}

/** What is known of an expression holds for the one that replaces it. */
export function carried(facts: BodyFacts, from: Expr, to: Expr): Expr {
  if (from !== to) for (const known of [facts.moves, facts.ordered, facts.plain, facts.onVec]) if (known.has(from)) known.add(to);
  return to;
}

export type Use =
  /** The value is copied out. */
  | "copy"
  | "move"
  /** A reference to the place, or a look at a part of it. */
  | "shared"
  /** A write, or an exclusive reference. */
  | "exclusive";

/** A variable and the fields below it. An element stands for the whole array. */
export interface Access {
  readonly path: readonly (string | number)[];
  readonly use: Use;
  /** The reference local the place is reached through, for a place that is used because the local is. */
  readonly via?: string;
}

export interface Effects {
  readonly accesses: readonly Access[];
  /** A function runs that can stop the program or report to the host. */
  readonly calls: boolean;
  /** An element is looked up, which stops the program outside the array. */
  readonly stops: boolean;
  /** A place changes. An exclusive reference alone changes nothing. */
  readonly stores: boolean;
  /** A place that is not a variable of the function changes: the change is there after the program has stopped. */
  readonly leaks: boolean;
  /** Control can leave the statement. */
  readonly jumps: boolean;
  /** Blocks that run or may run after the parts above, without their own effects. */
  readonly nested: readonly (Block | Expr)[];
}

/** What an evaluation does, in order. */
export type Step =
  | { readonly kind: "access"; readonly access: Access }
  | { readonly kind: "calls" | "stops" | "stores" | "leaks" | "jumps" }
  | { readonly kind: "nested"; readonly part: Block | Expr }
  /** Around the steps of a place that begins with a variable another expression can stand for. */
  | { readonly kind: "enter"; readonly hole: Hole }
  | { readonly kind: "leave" };

/** Where a variable that is used once stands in an expression. */
export interface Hole {
  readonly name: string;
  /** The longest place that begins with the variable, and where it stands. */
  readonly place: Expr;
  readonly at: At;
  readonly use: Use;
  /** The variable is the root of a longer place. */
  readonly projected: boolean;
}

/** What an evaluation reads a statement with whose variables are replaced one by one. */
export interface Filling {
  /** How often the body names each variable. */
  readonly uses: ReadonlyMap<string, number>;
  /** What stands for a variable. The syntax tree still has the variable. */
  readonly filled: ReadonlyMap<string, Expr>;
}

/** The position of an expression. */
export interface At {
  readonly use: Use;
  /** The expression is the whole value of the statement. */
  readonly whole: boolean;
  /** Rust takes the type of a literal from the position. */
  readonly typed: boolean;
}

const VALUE: At = { use: "copy", whole: false, typed: false };
const TYPED: At = { use: "copy", whole: false, typed: true };
const WHOLE: At = { use: "copy", whole: true, typed: true };
const LENT: At = { use: "shared", whole: false, typed: false };
const WRITTEN: At = { use: "exclusive", whole: false, typed: false };

/** Collects the effects of statements. */
export class Evaluation {
  private list: Step[] = [];
  /** Above zero inside the right side of `&&` and `||`, which may not run. */
  private conditional = 0;

  constructor(
    private readonly facts: BodyFacts,
    private readonly filling: Filling | null = null,
  ) {}

  steps(): readonly Step[] {
    return this.list;
  }

  effects(): Effects {
    const accesses: Access[] = [];
    const nested: (Block | Expr)[] = [];
    const seen = { calls: false, stops: false, stores: false, leaks: false, jumps: false };
    for (const step of this.list) {
      switch (step.kind) {
        case "access":
          accesses.push(step.access);
          break;
        case "nested":
          nested.push(step.part);
          break;
        case "calls":
        case "stops":
        case "stores":
        case "leaks":
        case "jumps":
          seen[step.kind] = true;
          break;
        case "enter":
        case "leave":
          break;
        default:
          unreachable(step, "step");
      }
    }
    return { accesses, nested, ...seen };
  }

  /** The parts of a statement that run once and first. Its blocks are recorded and not entered. */
  head(stmt: Stmt): void {
    switch (stmt.kind) {
      case "let":
        if (stmt.init !== null) this.matched(stmt.pat, stmt.init, stmt.pat.kind === "ident" ? { ...WHOLE, typed: stmt.ty !== null } : WHOLE);
        return;
      case "letElse":
        this.matched(stmt.pat, stmt.init, VALUE);
        this.nest(stmt.orElse);
        return;
      case "expr":
        return this.visit(stmt.expr, WHOLE);
      case "item":
      case "empty":
        return;
      default:
        return unreachable(stmt, "statement");
    }
  }

  /** The value of a block: its tail. */
  tail(expr: Expr, typed = true): void {
    this.visit(expr, { ...WHOLE, typed });
  }

  /** Everything a block does, in any order. */
  inside(part: Block | Expr): void {
    const outer = this.list;
    this.list = [];
    if (part.kind !== "block") this.tail(part);
    else {
      for (const stmt of part.stmts) this.head(stmt);
      if (part.tail !== null) this.tail(part.tail);
    }
    const own = this.list;
    this.list = outer;
    for (const step of own) if (step.kind !== "nested") outer.push(step);
    for (const step of own) if (step.kind === "nested") this.inside(step.part);
  }

  private nest(...parts: readonly (Block | Expr)[]): void {
    for (const part of parts) this.list.push({ kind: "nested", part });
  }

  private note(kind: "calls" | "stops" | "stores" | "leaks" | "jumps"): void {
    this.list.push({ kind });
  }

  /** What stands at a variable that is replaced. */
  seen(expr: Expr): Expr {
    let value = expr;
    for (let name = variableOf(value); name !== null; name = variableOf(value)) {
      const filled = this.filling?.filled.get(name);
      if (filled === undefined) break;
      value = filled;
    }
    return value;
  }

  visit(expr: Expr, at: At): void {
    switch (expr.kind) {
      case "lit":
      case "text":
        return;
      case "continue":
        this.note("jumps");
        return;
      case "path":
      case "field":
      case "tupleField":
      case "index":
        return this.place(expr, at);
      case "unary":
        return expr.op === "*" ? this.place(expr, at) : this.visit(expr.expr, VALUE);
      case "ref":
        return this.visit(expr.expr, { ...(expr.mutable ? WRITTEN : LENT), typed: at.typed });
      case "cast":
      case "try":
        return this.visit(expr.expr, VALUE);
      case "binary": {
        this.visit(expr.left, VALUE);
        const isConditional = expr.op === "&&" || expr.op === "||";
        this.conditional += isConditional ? 1 : 0;
        this.visit(expr.right, VALUE);
        this.conditional -= isConditional ? 1 : 0;
        return;
      }
      case "assign":
        this.visit(expr.value, expr.op === "=" ? WHOLE : VALUE);
        return this.written(expr.place);
      case "call": {
        for (const arg of expr.args) this.visit(arg, { ...VALUE, typed: typesOperands(expr.callee) ?? at.typed });
        if (!this.facts.plain.has(expr) && !isConstructor(expr.callee)) this.note("calls");
        return;
      }
      case "methodCall":
        return this.method(expr);
      case "macro": {
        const { body } = expr;
        if (body.kind === "repeat") {
          this.visit(body.value, VALUE);
          return this.visit(body.len, VALUE);
        }
        const tests = body.args.some((arg) => arg.kind === "pat");
        for (const arg of body.args) if (arg.kind === "expr") this.visit(arg.expr, tests ? LENT : { ...VALUE, typed: at.typed });
        return;
      }
      case "struct":
        for (const { value } of expr.fields) this.visit(value, TYPED);
        if (expr.base !== null) this.visit(expr.base, VALUE);
        return;
      case "tuple":
      case "array":
        for (const elem of expr.elems) this.visit(elem, { ...VALUE, typed: at.typed });
        return;
      case "repeat":
        this.visit(expr.value, VALUE);
        return this.visit(expr.len, VALUE);
      case "range":
        if (expr.lo !== null) this.visit(expr.lo, VALUE);
        if (expr.hi !== null) this.visit(expr.hi, VALUE);
        return;
      case "block":
      case "unsafe":
      case "loop":
      case "while":
      case "closure":
        // The condition of a loop runs more than once.
        if (expr.kind === "while") this.nest(...(expr.cond.kind === "letCond" ? [expr.cond.expr] : [expr.cond]));
        this.nest(expr.kind === "unsafe" ? expr.block : expr.kind === "block" ? expr : expr.body);
        return;
      case "if":
        this.cond(expr.cond);
        this.nest(expr.then);
        if (expr.orElse !== null) this.nest(expr.orElse);
        return;
      case "match":
        this.arms(expr.scrutinee, expr.arms.map((arm) => arm.pat));
        for (const { guard, body } of expr.arms) this.nest(...(guard === null ? [body] : [guard, body]));
        return;
      case "for":
        this.visit(expr.iter, VALUE);
        this.nest(expr.body);
        return;
      case "break":
      case "return":
        if (expr.value !== null) this.visit(expr.value, { ...WHOLE, typed: expr.kind === "return" });
        this.note("jumps");
        return;
      default:
        return unreachable(expr, "expression");
    }
  }

  private cond(cond: Cond): void {
    if (cond.kind === "letCond") this.matched(cond.pat, cond.expr, VALUE);
    else this.visit(cond, VALUE);
  }

  /** A tested place is looked at, and a pattern that binds by value takes its parts out. */
  private matched(pattern: Pattern, expr: Expr, at: At): void {
    if (pattern.kind === "ident" && !pattern.byRef) return this.visit(expr, at);
    this.arms(expr, [pattern]);
  }

  private arms(scrutinee: Expr, patterns: readonly Pattern[]): void {
    const modes = new Set(patterns.flatMap(bindingModes));
    const isLent = this.seen(scrutinee).kind === "ref";
    // A pattern without names reads which variant it is, and holds nothing.
    this.visit(scrutinee, modes.has("exclusive") ? WRITTEN : modes.has("move") && !isLent ? { ...VALUE, use: "move" } : modes.size === 0 ? VALUE : LENT);
  }

  /**
   * The receiver is found first and lent when the call begins, so an argument may read a
   * receiver that is written. An element is not found without borrowing its array.
   */
  private method({ receiver, name, args }: Extract<Expr, { readonly kind: "methodCall" }>): void {
    const effect = methodEffect(name);
    const writes = effect.receiver === "exclusive";
    const given = this.seen(receiver);
    // A reference that takes the place of a variable is not written in front of a method.
    const object = given !== receiver && given.kind === "ref" ? given.expr : receiver;
    this.visit(object, { ...VALUE, use: effect.receiver === "value" ? "copy" : writes && this.parts(object).layers.some(({ kind }) => kind === "index") ? "exclusive" : "shared" });
    for (const arg of args) this.visit(arg, VALUE);
    if (writes) this.written(object);
    if (effect.calls) this.note("calls");
  }

  private lookedUp(indices: readonly Expr[]): void {
    for (const index of indices) {
      this.visit(index, VALUE);
      this.note("stops");
    }
  }

  /** The place is found before it changes. */
  private written(place: Expr): void {
    const { variables, shared, exclusive } = this.facts;
    const root = variableOf(this.parts(place).root);
    this.visit(place, WRITTEN);
    this.note("stores");
    if (root === null || !variables.has(root) || shared.has(root) || exclusive.has(root)) this.note("leaks");
  }

  /**
   * The fields, elements and references a place follows, from the outside in, and what it
   * begins with. To follow a reference that takes the place of a variable is to name the
   * place it was taken of.
   */
  private parts(place: Expr): { readonly layers: readonly Layer[]; readonly root: Expr } {
    const layers: Layer[] = [];
    for (let root = place; ; ) {
      if (root.kind === "field" || root.kind === "tupleField" || root.kind === "index") {
        layers.push(root);
        root = root.object;
        continue;
      }
      if (root.kind === "unary" && root.op === "*") {
        layers.push(root);
        root = root.expr;
        continue;
      }
      const value = this.seen(root);
      const outside = layers.at(-1);
      if (value === root) return { layers, root };
      if (value.kind !== "ref" || outside === undefined) root = value;
      else {
        root = value.expr;
        if (outside.kind === "unary") {
          layers.pop();
          carried(this.facts, outside, root);
        }
      }
    }
  }

  /** A place: its index operands are evaluated, then it is used. */
  private place(expr: Expr, at: At): void {
    const { layers, root } = this.parts(expr);
    const projected = layers.length > 0;
    if (!projected && root !== expr) return this.visit(root, at);
    const path: (string | number)[] = [];
    const indices: Expr[] = [];
    for (const layer of layers) {
      switch (layer.kind) {
        case "field":
          path.unshift(layer.name);
          break;
        case "tupleField":
          path.unshift(layer.index);
          break;
        case "index":
          // What is below an element is not told apart.
          path.length = 0;
          indices.unshift(layer.index);
          break;
        case "unary":
          break;
        default:
          unreachable(layer, "projection");
      }
    }
    const name = variableOf(root);
    if (name === null) {
      // A path of more segments is a constant. Any other root is a value the place is a part of.
      if (root.kind !== "path") this.visit(root, { use: at.use === "copy" ? "shared" : at.use, whole: false, typed: false });
      this.lookedUp(indices);
      return;
    }
    const use = at.use !== "copy" ? at.use : this.facts.moves.has(expr) ? "move" : !projected && this.facts.exclusive.has(name) ? "exclusive" : "copy";
    const isHole = this.conditional === 0 && this.filling?.uses.get(name) === 1;
    if (isHole) this.list.push({ kind: "enter", hole: { name, place: expr, at, use, projected } });
    const access: Access = { path: [name, ...path], use };
    // The array is borrowed before the index is evaluated.
    if (indices.length > 0) this.list.push({ kind: "access", access: use === "exclusive" ? access : { ...access, use: "shared" } });
    this.lookedUp(indices);
    this.list.push({ kind: "access", access });
    for (const origin of this.facts.origins.get(name) ?? []) this.list.push({ kind: "access", access: { ...origin, via: name } });
    if (isHole) this.list.push({ kind: "leave" });
  }
}

type Layer = Extract<Expr, { readonly kind: "field" | "tupleField" | "index" | "unary" }>;

/** The functions of the prelude that make a value: those of a text are nodes or a copy. */
const CONSTRUCTORS: Readonly<Record<string, ReadonlySet<string>>> = {
  Vec: new Set(["new", "with_capacity"]),
};

function isConstructor(callee: Expr): boolean {
  if (callee.kind !== "path") return false;
  if (isTextCopy(callee)) return true;
  const [type, name, ...more] = callee.path.segments;
  if (type === undefined || name === undefined) return type?.name === "Some";
  return more.length === 0 && (CONSTRUCTORS[type.name]?.has(name.name) ?? false);
}

/**
 * Whether the operands of a call have the types a declaration gives them: the functions and
 * variants of the program have one. The functions of the runtime are generic. Null for a
 * constructor of a generic type, whose operand has the type the position of the call gives.
 */
export function typesOperands(callee: Expr): boolean | null {
  if (callee.kind !== "path") return false;
  if (isTextCopy(callee)) return true;
  const [first, second, ...rest] = callee.path.segments;
  if (second === undefined) return first?.name === "Some" ? null : true;
  if (first?.name === "microts" && rest.length > 0 && (second.name === "Link" || second.name === "Nest")) return null;
  return first?.name !== "microts" && first?.name !== "core";
}

export const isRead = (use: Use): boolean => use === "copy" || use === "shared";

/**
 * Whether two accesses have one result in either order. Of two uses of one reference, the
 * paths below it decide, which are accesses of their own.
 */
export function independent(a: Access, b: Access): boolean {
  if (a.via !== undefined && a.via === b.via) return true;
  if (isRead(a.use) && isRead(b.use)) return true;
  const length = Math.min(a.path.length, b.path.length);
  for (let i = 0; i < length; i++) if (a.path[i] !== b.path[i]) return true;
  return false;
}

/**
 * Whether two evaluations can change places. Calls keep their order: each can stop the
 * program or report to the host. An element is not looked up on the other side of a call, or
 * of a write that is seen after the program has stopped there.
 */
export function commute(a: Effects, b: Effects): boolean {
  if (a.jumps || b.jumps || a.nested.length > 0 || b.nested.length > 0) return false;
  if ((a.calls && (b.calls || b.stores)) || (b.calls && a.stores)) return false;
  if ((a.stops && (b.calls || b.leaks)) || (b.stops && (a.calls || a.leaks))) return false;
  return a.accesses.every((x) => b.accesses.every((y) => independent(x, y)));
}

/** Whether an evaluation can change places with one step of another one: `commute`, step by step. */
export function passesStep(own: Effects, step: Step): boolean {
  if (step.kind === "enter" || step.kind === "leave") return true;
  if (own.jumps || own.nested.length > 0) return false;
  switch (step.kind) {
    case "access":
      return own.accesses.every((access) => independent(access, step.access));
    case "calls":
      return !own.calls && !own.stores && !own.stops;
    case "stops":
      return !own.calls && !own.leaks;
    case "stores":
      return !own.calls;
    case "leaks":
      return !own.stops;
    case "jumps":
    case "nested":
      return false;
    default:
      return unreachable(step, "step");
  }
}
