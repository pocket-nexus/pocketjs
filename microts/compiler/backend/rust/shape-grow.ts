// Arrays and texts that grow. MIR adds elements one by one and gives every value it adds a
// variable; the forms here add the same elements in the same order with fewer allocations:
// a loop that pushes each element adds all of them, an array that is built to be added to
// another one is not built, and an array whose parts are known has room for them.

import type { Block, Expr, Stmt, Type } from "./ast.ts";
import { array, binary, block, call, deref, lit, path, ref, stmt as statement } from "./build.ts";
import { RUNTIME } from "./runtime-abi.ts";
import { isMethod, method } from "./rust-methods.ts";
import { forEachExpr, isCallOf, isPath, mapBlock, mapParts, type Mapper, mapStmt, variableOf } from "./rust-walk.ts";
import { type BodyFacts, Evaluation, independent } from "./shape-effects.ts";
import { needsType } from "./shape-fold.ts";
import { isElement, isPlace, receiverOf, referent, samePlace } from "./shape-place.ts";
import { elementsOf, withoutSuffix } from "./shape-polish.ts";
import { mentions } from "./shape-rename.ts";
import { appendedTo, isApart } from "./shape-text.ts";
import { leaves } from "./shape-value.ts";
import { sourceOfCopy } from "./text-forms.ts";

type Of<K extends Expr["kind"]> = Extract<Expr, { readonly kind: K }>;
type Let = Extract<Stmt, { readonly kind: "let" }>;

/** Elements of a literal that are pushed one by one; more of them are added from an array. */
const PUSHED = 4;

/** `tidy` gives an `if` its last form after a branch has become empty. */
export function withGrowth(body: Block, facts: BodyFacts, tidy: Mapper): Block {
  const uses = new Map<string, number>();
  forEachExpr(body, (expr) => {
    const name = variableOf(expr);
    if (name !== null) uses.set(name, (uses.get(name) ?? 0) + 1);
  });
  return new Growth(facts, uses, tidy).block(body);
}

class Growth {
  constructor(
    private readonly facts: BodyFacts,
    /** How often the body names each variable. */
    private readonly uses: ReadonlyMap<string, number>,
    private readonly tidy: Mapper,
  ) {}

  private readonly inner: Mapper = (expr) => (expr.kind === "block" ? this.block(expr) : mapParts(expr, this.inner));

  block(body: Block): Block {
    const { stmts, tail } = mapBlock(body, this.inner);
    const atEnd = this.atEnd(stmts);
    const added = this.distributed(atEnd).flatMap((stmt) => this.looped(stmt) ?? this.expanded(stmt));
    return { ...body, stmts: this.sized(added), tail };
  }

  // ---------------------------------------------------------------- positions at the end

  /** `replace_range(&mut xs, n, 0, items)` with the length of `xs` in `n` adds the items behind the last element. */
  private atEnd(stmts: readonly Stmt[]): readonly Stmt[] {
    const out = [...stmts];
    for (let i = 0; i < out.length; i++) {
      const length = out[i];
      if (length?.kind !== "let" || length.pat.kind !== "ident" || length.pat.mutable || length.init === null) continue;
      const counted = length.init.kind === "cast" ? length.init.expr : length.init;
      if (!isMethod(counted, "len")) continue;
      const { name } = length.pat;
      const at = out.findIndex((stmt, j) => j > i && mentions({ kind: "stmt", stmt }, name));
      const use = out[at];
      const put = use?.kind === "expr" ? insertion(use.expr) : null;
      if (put === null || variableOf(put.start) !== name) continue;
      if (!samePlace(receiverOf(referent(put.target)), receiverOf(counted.receiver)) || this.changes(out.slice(i + 1, at), counted.receiver)) continue;
      out[at] = this.addition(put);
      if (this.uses.get(name) === 1) out.splice(i--, 1);
    }
    return out;
  }

  /** The items behind the last element, as a method of the `Vec` where the target is one. */
  private addition({ call: from, target, items, isOne }: Insertion): Stmt {
    if (this.facts.onVec.has(from)) return statement(method(receiverOf(referent(target)), isOne ? "push" : "extend", isOne ? withoutSuffix(items) : items));
    return statement(call(isOne ? RUNTIME.pushItem : RUNTIME.appendItems, target, items));
  }

  /** Whether the statements can write the place, or what the way to it reads. */
  private changes(stmts: readonly Stmt[], place: Expr): boolean {
    return !this.keeps(place, this.evaluated(block(stmts)));
  }

  private evaluated(expr: Expr): Evaluation {
    const evaluation = new Evaluation(this.facts);
    evaluation.inside(expr);
    return evaluation;
  }

  private keeps(place: Expr, evaluation: Evaluation): boolean {
    const { accesses } = evaluation.effects();
    return this.evaluated(ref(place)).effects().accesses.every((read) => accesses.every((access) => independent({ ...read, use: "shared" }, access)));
  }

  // ---------------------------------------------------------------- a choice that is added

  /** A value that branches build and the next statement adds is added in the branches. */
  private distributed(stmts: readonly Stmt[]): readonly Stmt[] {
    const out = [...stmts];
    for (let i = out.length - 2; i >= 0; i--) {
      const chosen = out[i];
      const user = out[i + 1];
      if (chosen?.kind !== "let" || user?.kind !== "expr") continue;
      const whole = this.distribute(chosen, user.expr);
      if (whole !== null) out.splice(i, 2, statement(whole));
    }
    return out;
  }

  private distribute({ pat, init, ty }: Let, user: Expr): Expr | null {
    if (pat.kind !== "ident" || this.uses.get(pat.name) !== 1 || (init?.kind !== "if" && init?.kind !== "match")) return null;
    const add = this.adder(user, pat.name, ty);
    if (add === null) return null;
    let gains = false;
    let isWhole = true;
    const leaf = (value: Expr): Block => {
      if (leaves(value)) return block([statement(value)]);
      const given = add(value);
      if (given === null) isWhole = false;
      else if (given.gains) gains = true;
      return block(given?.stmts ?? []);
    };
    const inBranch = (value: Expr): Expr => {
      switch (value.kind) {
        case "if": {
          const orElse = value.orElse === null ? null : inBranch(value.orElse);
          return { ...value, then: inBlock(value.then), orElse: orElse?.kind === "if" || orElse?.kind === "block" ? orElse : null };
        }
        case "match":
          return { ...value, arms: value.arms.map((arm) => ({ ...arm, body: inBranch(arm.body) })) };
        case "block":
          return inBlock(value);
        // Every other expression is the value itself.
        default:
          return leaf(value);
      }
    };
    const inBlock = (value: Block): Block => {
      // A labelled block can have further values in its jumps.
      if (value.label !== null) isWhole = false;
      if (value.tail === null) return value;
      const last = inBranch(value.tail);
      return last.kind === "block" && last.label === null ? { ...value, stmts: [...value.stmts, ...last.stmts], tail: null } : { ...value, stmts: [...value.stmts, statement(last)], tail: null };
    };
    const result = inBranch(init);
    return isWhole && gains ? this.tidy(result) : null;
  }

  /**
   * How a statement that adds the variable `name` adds another value. A value that needs the
   * type of the variable, or that reads what is written, cannot take its place.
   */
  private adder(user: Expr, name: string, ty: Type | null): ((value: Expr) => { readonly stmts: readonly Stmt[]; readonly gains: boolean } | null) | null {
    const { facts } = this;
    if (isCallOf(user, RUNTIME.appendText)) {
      const [target, parts] = user.args;
      const [only, ...more] = parts?.kind === "tuple" ? parts.elems : [];
      if (target === undefined || more.length > 0 || only?.kind !== "ref" || variableOf(only.expr) !== name || isElement(referent(target))) return null;
      return (value) => (isApart(facts, value, target) ? appendedTo(target, value) : null);
    }
    const added = this.extension(user);
    if (added === null || variableOf(added.items) !== name || isElement(added.target)) return null;
    return (value) => {
      const isList = elementsOf(value) !== null || isPath(value.kind === "call" ? value.callee : value, "Vec", "new");
      const source = copiedFrom(value);
      if ((!isList && needsType(value)) || !isApart(facts, value, ref(added.target))) return null;
      return { stmts: source === null ? this.added(added.target, value) : [this.copied(added.target, source, isNumbers(ty))], gains: isList || source !== null };
    };
  }

  /** The parts of `xs.extend(items)`. */
  private extension(expr: Expr): { readonly target: Expr; readonly items: Expr } | null {
    if (!isMethod(expr, "extend")) return null;
    const [items] = expr.args;
    return items === undefined ? null : { target: expr.receiver, items };
  }

  // ---------------------------------------------------------------- literals and loops

  /** An array literal that is added to a `Vec` is no array, and a copy that is made to be added is not made. */
  private expanded(stmt: Stmt): readonly Stmt[] {
    const parts = stmt.kind === "expr" ? this.extension(stmt.expr) : null;
    if (parts === null) return [stmt];
    const source = copiedFrom(parts.items);
    if (source !== null) return isApart(this.facts, source, ref(parts.target)) ? [this.copied(parts.target, source, false)] : [stmt];
    return isElement(parts.target) ? [stmt] : this.added(parts.target, parts.items);
  }

  private added(target: Expr, items: Expr): readonly Stmt[] {
    const elems = items.kind === "array" ? items.elems : items.kind === "call" && isPath(items.callee, "Vec", "new") ? [] : elementsOf(items);
    if (elems === null) return [statement(method(target, "extend", items))];
    // The type of the target gives the elements theirs.
    const [first, ...rest] = elems;
    const typed = first === undefined ? [] : [withoutSuffix(first), ...rest];
    return typed.length <= PUSHED ? typed.map((elem) => statement(method(target, "push", elem))) : [statement(method(target, "extend", array(typed)))];
  }

  /** Adds the elements of an array that stays. Those that are bitwise copyable are copied as one block. */
  private copied(target: Expr, source: Expr, isBitwise: boolean): Stmt {
    if (!isBitwise) return statement(method(target, "extend", method(method(source, "iter"), "cloned")));
    const name = variableOf(source) ?? "";
    const isLent = this.facts.shared.has(name) || this.facts.exclusive.has(name);
    return statement(method(target, "extend_from_slice", isLent ? source : ref(source)));
  }

  /** `for x in items { xs.push(x); }`, where `x` is given on as it is, or a copy of what it refers to. */
  private looped(stmt: Stmt): readonly Stmt[] | null {
    if (stmt.kind !== "expr" || stmt.expr.kind !== "for" || stmt.expr.label !== null || stmt.expr.pat.kind !== "ident") return null;
    const { iter, body, pat } = stmt.expr;
    const [only, ...more] = body.stmts;
    const push = more.length > 0 || body.tail !== null || only?.kind !== "expr" ? null : only.expr;
    if (push === undefined || push === null || !isMethod(push, "push")) return null;
    const [value] = push.args;
    const target = push.receiver;
    // Without elements the loop does not look the target up.
    if (value === undefined || !isPlace(target) || isElement(target) || mentions({ kind: "tail", expr: target }, pat.name)) return null;
    // The method is lent the target before the elements are evaluated, which may look at it and not write it.
    if (!this.keeps(target, this.evaluated(iter))) return null;
    if (variableOf(value) === pat.name) {
      const source = isMethod(iter, "copied") ? iteratedBy(iter.receiver) : null;
      return source === null ? this.added(target, iter) : [this.copied(target, source, true)];
    }
    const source = iteratedBy(iter);
    return source === null || !isCopyOf(value, pat.name) ? null : [this.copied(target, source, false)];
  }

  // ---------------------------------------------------------------- room

  /** A new array that the statements behind it add known numbers of elements to is made with room for all. */
  private sized(stmts: readonly Stmt[]): readonly Stmt[] {
    const out = [...stmts];
    for (let i = 0; i < out.length; i++) {
      const made = out[i];
      if (made?.kind !== "let" || made.pat.kind !== "ident" || !made.pat.mutable || made.init === null) continue;
      const first = this.parts(made.init, path(made.pat.name), isNumbers(made.ty));
      if (first === null) continue;
      const lengths: Expr[] = [...first.lengths];
      let count = first.count;
      let parts = first.stmts.length;
      let end = i + 1;
      const before = this.evaluated(block(first.stmts));
      for (; end < out.length; end++) {
        const addition = this.additionTo(out[end], made.pat.name);
        if (addition === null || !addition.lengths.every((length) => this.keeps(length, before))) break;
        lengths.push(...addition.lengths);
        count += addition.count;
        parts++;
        before.inside(block(out.slice(end, end + 1)));
      }
      if (end === i + 1 || parts < 2 || lengths.length === 0) continue;
      const terms = [...lengths.map((length): Expr => method(length, "len")), ...(count > 0 ? [lit.int(BigInt(count))] : [])];
      const [head, ...tail] = terms;
      if (head === undefined) continue;
      const room = tail.reduce((sum, term) => binary(sum, "+", term), head);
      out.splice(i, 1, { ...made, init: call("Vec::with_capacity", room) }, ...first.stmts);
      i += first.stmts.length;
    }
    return out;
  }

  /** The value a new array starts with, as additions to an empty one. */
  private parts(init: Expr, target: Expr, isBitwise: boolean): { readonly stmts: readonly Stmt[]; readonly lengths: readonly Expr[]; readonly count: number } | null {
    const source = copiedFrom(init);
    if (source !== null) return isPlace(source) && !isElement(source) ? { stmts: [this.copied(target, source, isBitwise)], lengths: [source], count: 0 } : null;
    const elems = init.kind === "call" && isPath(init.callee, "Vec", "new") ? [] : elementsOf(init);
    return elems && { stmts: this.added(target, array(elems)), lengths: [], count: elems.length };
  }

  /** What a statement adds to the variable: one element, or those of places whose lengths are known in front. */
  private additionTo(stmt: Stmt | undefined, name: string): { readonly lengths: readonly Expr[]; readonly count: number } | null {
    if (stmt?.kind !== "expr" || stmt.expr.kind !== "methodCall" || variableOf(stmt.expr.receiver) !== name) return null;
    const [value] = stmt.expr.args;
    if (value === undefined || mentions({ kind: "tail", expr: value }, name)) return null;
    if (stmt.expr.name === "push") return { lengths: [], count: 1 };
    if (stmt.expr.name !== "extend" && stmt.expr.name !== "extend_from_slice") return null;
    if (value.kind === "array") return { lengths: [], count: value.elems.length };
    const cloned = isMethod(value, "cloned") ? iteratedBy(value.receiver) : null;
    const source = cloned ?? (value.kind === "ref" ? value.expr : value);
    return isPlace(source) && !isElement(source) ? { lengths: [receiverOf(source)], count: 0 } : null;
  }
}

/** A call that inserts at a position and removes nothing. */
interface Insertion {
  readonly call: Expr;
  readonly target: Expr;
  readonly start: Expr;
  readonly items: Expr;
  /** `items` is one element. */
  readonly isOne: boolean;
}

function insertion(expr: Expr): Insertion | null {
  const isOne = isCallOf(expr, RUNTIME.putAt);
  if (!isOne && !isCallOf(expr, RUNTIME.replaceRange)) return null;
  const [target, start, ...rest] = expr.args;
  const items = rest.at(-1);
  if (target === undefined || start === undefined || items === undefined || (!isOne && !isNumber(rest[0], 0n))) return null;
  return { call: expr, target, start, items, isOne };
}

/** The place `iter()` is called on. */
function iteratedBy(iter: Expr): Expr | null {
  return isMethod(iter, "iter") ? iter.receiver : null;
}

/** The array that `to_vec()` copies. */
function copiedFrom(value: Expr): Expr | null {
  return isMethod(value, "to_vec") ? value.receiver : null;
}

/** The value is a copy of the element a loop lends: `x.clone()`, a copy of the text, `x.to_vec()` or `*x`. */
function isCopyOf(value: Expr, item: string): boolean {
  if (isMethod(value, "clone", "to_vec")) return variableOf(value.receiver) === item;
  if (value.kind === "unary") return value.op === "*" && variableOf(value.expr) === item;
  const text = sourceOfCopy(value);
  return text?.kind === "ref" && samePlace(text.expr, deref(path(item)));
}

const NUMBERS: ReadonlySet<string> = new Set(["i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64", "usize", "f32", "f64", "bool"]);

/** The type of an array of numbers or truth values. */
function isNumbers(ty: Type | null): boolean {
  const args = ty?.kind === "path" ? ty.path.segments.at(-1)?.args : undefined;
  const elem = args?.kind === "angle" ? args.args[0] : undefined;
  return elem?.kind === "type" && elem.ty.kind === "path" && NUMBERS.has(elem.ty.path.segments[0]?.name ?? "");
}

function isNumber(expr: Expr | undefined, value: bigint): boolean {
  return expr?.kind === "lit" && expr.lit.kind === "int" && expr.lit.value === value;
}
