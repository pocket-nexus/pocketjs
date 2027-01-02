// What the evaluation of an expression reads, writes and can stop at, in the order of its
// parts. A temporary moves to the place where it is used when what Rust evaluates in
// between does not notice: see `commute`.
//
// Accesses are told apart by the path of fields below a variable. To use a local that holds
// a reference is to use what it points into as well: the borrow lasts until then.

import { unreachable } from "../../support/assert.ts";
import type { Block, Cond, Expr, Pattern, Stmt } from "./ast.ts";
import { mapBlock, mapParts, type Mapper, variableOf } from "./rust-walk.ts";

/** What the emitter knows of a body and the syntax does not show. */
export interface BodyFacts {
  /** Places whose value is moved out: it is not bitwise copyable. */
  readonly moves: WeakSet<Expr>;
  /** Comparisons whose operands are always ordered, so that `<` is the negation of `>=`. */
  readonly ordered: WeakSet<Expr>;
  /** Calls that give a value and do nothing else: they do not stop the program, report to the host or write. */
  readonly plain: WeakSet<Expr>;
  readonly variables: Set<string>;
  /** Those without a name in the source. */
  readonly temporaries: Set<string>;
  /** The variables that are declared with `mut`. */
  readonly mutable: Set<string>;
  /** The variables of a string or an array type that hold a reference to the stored value, `&String` or `&Vec<T>`, where others hold a slice. */
  readonly stored: Set<string>;
  /** The variables that hold a shared reference. */
  readonly shared: Set<string>;
  /** The variables that hold an exclusive reference: to pass one on lends what it names. */
  readonly exclusive: Set<string>;
  /** What the reference locals point into: see `recordOrigins`. A parameter points to nothing the body can name. */
  readonly origins: Map<string, readonly Access[]>;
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

/** Where a variable stands in an expression. */
export interface Position {
  /** What happens before the variable is evaluated. */
  readonly before: Effects;
  readonly use: Use;
  /** The variable is the root of a longer place, or the receiver of a method. */
  readonly projected: boolean;
  /** The expression is the whole value of the statement. */
  readonly whole: boolean;
  /** Rust takes the type of a literal from the position. */
  readonly typed: boolean;
}

interface At {
  readonly use: Use;
  readonly whole: boolean;
  readonly typed: boolean;
}

const VALUE: At = { use: "copy", whole: false, typed: false };
const TYPED: At = { use: "copy", whole: false, typed: true };
const WHOLE: At = { use: "copy", whole: true, typed: true };
const LENT: At = { use: "shared", whole: false, typed: false };
const WRITTEN: At = { use: "exclusive", whole: false, typed: false };

/** The methods of the output that write their receiver. Every other one takes it by value or shared. */
const WRITING: ReadonlySet<string> = new Set(["iter_mut", "as_deref_mut", "push", "pop", "clear", "reverse", "log", "random"]);
/** The methods that take their receiver by value. */
const TAKING: ReadonlySet<string> = new Set(["into_iter", "enumerate", "copied", "rev", "map", "collect", "flatten", "unwrap_or", "unwrap_or_default"]);
/** Methods of the runtime crate's host trait report to the host; the others cannot stop the program. */
const REPORTING: ReadonlySet<string> = new Set(["log", "random", "now"]);

/** Collects the effects of statements. `target` is a variable whose position is wanted. */
export class Evaluation {
  private accesses: Access[] = [];
  private calls = false;
  private stops = false;
  private stores = false;
  private leaks = false;
  private jumps = false;
  private nested: (Block | Expr)[] = [];
  /** Above zero inside the right side of `&&` and `||`, which may not run. */
  private conditional = 0;
  position: Position | null = null;

  constructor(
    private readonly facts: BodyFacts,
    private readonly target: string | null = null,
  ) {}

  effects(): Effects {
    return { accesses: [...this.accesses], calls: this.calls, stops: this.stops, stores: this.stores, leaks: this.leaks, jumps: this.jumps, nested: [...this.nested] };
  }

  /** The parts of a statement that run once and first. Its blocks are recorded and not entered. */
  head(stmt: Stmt): void {
    switch (stmt.kind) {
      case "let":
        if (stmt.init !== null) this.matched(stmt.pat, stmt.init, stmt.pat.kind === "ident" ? { ...WHOLE, typed: stmt.ty !== null } : WHOLE);
        return;
      case "letElse":
        this.matched(stmt.pat, stmt.init, VALUE);
        this.nested.push(stmt.orElse);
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
    if (part.kind !== "block") this.tail(part);
    else {
      for (const stmt of part.stmts) this.head(stmt);
      if (part.tail !== null) this.tail(part.tail);
    }
    const inner = this.nested;
    this.nested = [];
    for (const each of inner) this.inside(each);
  }

  private visit(expr: Expr, at: At): void {
    switch (expr.kind) {
      case "lit":
        return;
      case "continue":
        this.jumps = true;
        return;
      case "path":
      case "field":
      case "tupleField":
      case "index":
        return this.place(expr, at);
      case "unary":
        return expr.op === "*" ? this.place(expr, at) : this.visit(expr.expr, VALUE);
      case "ref":
        return this.visit(expr.expr, expr.mutable ? WRITTEN : LENT);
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
        if (!this.facts.plain.has(expr) && !isConstructor(expr.callee)) this.calls = true;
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
        if (expr.kind === "while") this.nested.push(...(expr.cond.kind === "letCond" ? [expr.cond.expr] : [expr.cond]));
        this.nested.push(expr.kind === "unsafe" ? expr.block : expr.kind === "block" ? expr : expr.body);
        return;
      case "if":
        this.cond(expr.cond);
        this.nested.push(expr.then);
        if (expr.orElse !== null) this.nested.push(expr.orElse);
        return;
      case "match":
        this.arms(expr.scrutinee, expr.arms.map((arm) => arm.pat));
        for (const { guard, body } of expr.arms) this.nested.push(...(guard === null ? [body] : [guard, body]));
        return;
      case "for":
        this.visit(expr.iter, VALUE);
        this.nested.push(expr.body);
        return;
      case "break":
      case "return":
        if (expr.value !== null) this.visit(expr.value, { ...WHOLE, typed: expr.kind === "return" });
        this.jumps = true;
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
    const isLent = scrutinee.kind === "ref";
    // A pattern without names reads which variant it is, and holds nothing.
    this.visit(scrutinee, modes.has("exclusive") ? WRITTEN : modes.has("move") && !isLent ? { ...VALUE, use: "move" } : modes.size === 0 ? VALUE : LENT);
  }

  /**
   * The receiver is found first and lent when the call begins, so an argument may read a
   * receiver that is written. An element is not found without borrowing its array.
   */
  private method({ receiver, name, args }: Extract<Expr, { readonly kind: "methodCall" }>): void {
    const writes = WRITING.has(name);
    this.visit(receiver, { ...VALUE, use: TAKING.has(name) ? "copy" : writes && isElement(receiver) ? "exclusive" : "shared" });
    for (const arg of args) this.visit(arg, VALUE);
    if (writes) this.written(receiver);
    if (REPORTING.has(name)) this.calls = true;
  }

  private lookedUp(indices: readonly Expr[]): void {
    for (const index of indices) {
      this.visit(index, VALUE);
      this.stops = true;
    }
  }

  /** The place is found before it changes. */
  private written(place: Expr): void {
    const { variables, shared, exclusive } = this.facts;
    const root = rootOf(place);
    this.visit(place, WRITTEN);
    this.stores = true;
    if (root === null || !variables.has(root) || shared.has(root) || exclusive.has(root)) this.leaks = true;
  }

  /** A place: its index operands are evaluated, then it is used. */
  private place(expr: Expr, at: At): void {
    const path: (string | number)[] = [];
    let root = expr;
    const indices: Expr[] = [];
    for (;;) {
      if (root.kind === "field" || root.kind === "tupleField") {
        path.unshift(root.kind === "field" ? root.name : root.index);
        root = root.object;
      } else if (root.kind === "index") {
        // What is below an element is not told apart.
        path.length = 0;
        indices.unshift(root.index);
        root = root.object;
      } else if (root.kind === "unary" && root.op === "*") root = root.expr;
      else break;
    }
    const projected = root !== expr;
    const name = variableOf(root);
    if (name === null) {
      // A path of more segments is a constant. Any other root is a value the place is a part of.
      if (root.kind !== "path") this.visit(root, { use: at.use === "copy" ? "shared" : at.use, whole: false, typed: false });
      this.lookedUp(indices);
      return;
    }
    const use = at.use !== "copy" ? at.use : this.facts.moves.has(expr) ? "move" : !projected && this.facts.exclusive.has(name) ? "exclusive" : "copy";
    if (name === this.target && this.conditional === 0) this.position ??= { before: this.effects(), use, projected, whole: at.whole && !projected, typed: at.typed && !projected };
    const access: Access = { path: [name, ...path], use };
    // The array is borrowed before the index is evaluated.
    if (indices.length > 0) this.accesses.push(use === "exclusive" ? access : { ...access, use: "shared" });
    this.lookedUp(indices);
    this.accesses.push(access, ...(this.facts.origins.get(name) ?? []).map((origin): Access => ({ ...origin, via: name })));
  }
}

/** The functions of the prelude that make a value. */
const CONSTRUCTORS: Readonly<Record<string, ReadonlySet<string>>> = {
  String: new Set(["new", "from"]),
  Vec: new Set(["new", "with_capacity"]),
  Box: new Set(["new"]),
};

function isConstructor(callee: Expr): boolean {
  if (callee.kind !== "path") return false;
  const [type, name, ...more] = callee.path.segments;
  if (type === undefined || name === undefined) return type?.name === "Some";
  return more.length === 0 && (CONSTRUCTORS[type.name]?.has(name.name) ?? false);
}

/** The variable a place is a part of. */
function rootOf(place: Expr): string | null {
  switch (place.kind) {
    case "field":
    case "tupleField":
    case "index":
      return rootOf(place.object);
    case "unary":
      return place.op === "*" ? rootOf(place.expr) : null;
    default:
      return variableOf(place);
  }
}

function isElement(place: Expr): boolean {
  switch (place.kind) {
    case "index":
      return true;
    case "field":
    case "tupleField":
      return isElement(place.object);
    case "unary":
      return isElement(place.expr);
    default:
      return false;
  }
}

/**
 * Whether the operands of a call have the types a declaration gives them: the functions and
 * variants of the program have one. The functions of the runtime are generic. Null for a
 * constructor of a generic type, whose operand has the type the position of the call gives.
 */
export function typesOperands(callee: Expr): boolean | null {
  if (callee.kind !== "path") return false;
  const [first, ...rest] = callee.path.segments;
  if (rest.length === 0) return first?.name === "Some" ? null : true;
  if (first?.name === "Box") return null;
  return first?.name !== "microts" && first?.name !== "core";
}

/**
 * Records what each local that holds a reference points into: the places its value is made
 * from, as long as it is used. For the result of a call these are all places the call is
 * lent.
 */
export function recordOrigins(body: Block, facts: BodyFacts): void {
  const record = (names: readonly string[], expr: Expr) => {
    const held = names.filter((name) => facts.shared.has(name) || facts.exclusive.has(name));
    if (held.length === 0) return;
    const evaluation = new Evaluation(facts);
    evaluation.inside(expr);
    const { accesses } = evaluation.effects();
    for (const name of held) {
      const use = facts.exclusive.has(name) ? "exclusive" : "shared";
      facts.origins.set(name, [...(facts.origins.get(name) ?? []), ...accesses.map(({ path }): Access => ({ path, use }))]);
    }
  };
  const inExpr: Mapper = (expr) => {
    if (expr.kind === "block") return mapBlock({ ...expr, stmts: expr.stmts.map(inStmt) }, inExpr);
    if ((expr.kind === "if" || expr.kind === "while") && expr.cond.kind === "letCond") record(boundNames(expr.cond.pat), expr.cond.expr);
    if (expr.kind === "match") for (const { pat } of expr.arms) record(boundNames(pat), expr.scrutinee);
    if (expr.kind === "for") record(boundNames(expr.pat), expr.iter);
    if (expr.kind === "assign") record([variableOf(expr.place) ?? ""], expr.value);
    return mapParts(expr, inExpr);
  };
  const inStmt = (stmt: Stmt): Stmt => {
    if (stmt.kind === "let" && stmt.init !== null) record(boundNames(stmt.pat), stmt.init);
    if (stmt.kind === "letElse") record(boundNames(stmt.pat), stmt.init);
    return stmt;
  };
  inExpr(body);
}

function boundNames(pattern: Pattern): readonly string[] {
  switch (pattern.kind) {
    case "ident":
      return pattern.sub === null ? [pattern.name] : [pattern.name, ...boundNames(pattern.sub)];
    case "tupleStruct":
    case "tuple":
    case "slice":
      return pattern.elems.flatMap(boundNames);
    case "struct":
      return pattern.fields.flatMap((field) => boundNames(field.pat));
    case "ref":
      return boundNames(pattern.inner);
    case "or":
      return pattern.alts.flatMap(boundNames);
    case "wildcard":
    case "rest":
    case "const":
    case "range":
    case "path":
      return [];
    default:
      return unreachable(pattern, "pattern");
  }
}

type BindingMode = "shared" | "exclusive" | "move";

/** How the names of a pattern hold what they are bound to, as far as the pattern says it. */
function bindingModes(pattern: Pattern): readonly BindingMode[] {
  switch (pattern.kind) {
    case "ident":
      return [pattern.byRef ? (pattern.mutable ? "exclusive" : "shared") : "move", ...(pattern.sub === null ? [] : bindingModes(pattern.sub))];
    case "tupleStruct":
    case "tuple":
    case "slice":
      return pattern.elems.flatMap(bindingModes);
    case "struct":
      return pattern.fields.flatMap((field) => bindingModes(field.pat));
    case "ref":
      return bindingModes(pattern.inner);
    case "or":
      return pattern.alts.flatMap(bindingModes);
    case "wildcard":
    case "rest":
    case "const":
    case "range":
    case "path":
      return [];
    default:
      return unreachable(pattern, "pattern");
  }
}

const isRead = (use: Use): boolean => use === "copy" || use === "shared";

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
