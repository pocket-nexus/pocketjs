// Statements. A MIR body is structured, so each statement becomes one of Rust: what is
// decided here is which labels are written, which value is the tail of a block, and the
// form of a match.

import { unreachable } from "../../support/assert.ts";
import type { LabelId } from "../../support/ids.ts";
import type { MirBlock, MirConst, MirStmt, Operand, Rvalue } from "../../mir/nodes.ts";
import { rtOpInfo } from "../../mir/rtops.ts";
import { coversEveryValue } from "../../mir/verify-match.ts";
import { bindsOf, forEachStmt, lateBindingOf } from "../../mir/walk.ts";
import type { Block, Expr, MatchArm, Stmt } from "./ast.ts";
import {
  arm, assign, block, breakLoop, call, cast, closure, continueLoop, discard, forLoop, ifElse, letCond, letElse, letStmt, loop, match,
  method, pat, path, range, ret, stmt as statement,
} from "./build.ts";
import { Patterns } from "./emit-pattern.ts";
import { Operands } from "./emit-place.ts";
import { Rvalues } from "./emit-rvalue.ts";
import type { FnScope } from "./emit-scope.ts";
import { boundType, returnType } from "./emit-types.ts";
import { RUNTIME, trapCall } from "./runtime-abi.ts";
import { shapeBody } from "./shape.ts";

type Of<K extends MirStmt["kind"]> = Extract<MirStmt, { readonly kind: K }>;

/** What a `break` or `continue` can name, from the inside out. */
interface Target {
  readonly label: LabelId;
  readonly kind: "loop" | "block";
  /** A jump names the label. */
  named: boolean;
}

/** Where a block stands: the end of a block "last" is the end of the function. */
type Position = "inner" | "last";

export class Body {
  private readonly operands: Operands;
  private readonly rvalues: Rvalues;
  private readonly targets: Target[] = [];

  constructor(private readonly scope: FnScope) {
    this.operands = new Operands(scope);
    this.rvalues = new Rvalues(scope, this.operands);
  }

  fnBody(body: MirBlock): Block {
    return shapeBody(this.block(body, "last"), this.scope.facts, this.scope.fn.retRef !== null);
  }

  // ---------------------------------------------------------------- blocks

  private block({ stmts }: MirBlock, position: Position, first: readonly Stmt[] = []): Block {
    const { scope } = this;
    const out: Stmt[] = [...first];
    for (const [i, stmt] of stmts.entries()) {
      if (!scope.reachable(stmt)) break;
      const next = stmts[i + 1];
      const isLast = position === "last" && (next === undefined || !scope.reachable(next));
      const { before, written } = scope.within(stmt, () => (isLast ? this.last(stmt) : { stmts: this.stmt(stmt), tail: null }));
      out.push(...before, ...written.stmts);
      if (written.tail !== null) return block(out, written.tail);
    }
    return block(out);
  }

  /** The last statement of the function. What it returns is the value of the enclosing blocks. */
  private last(stmt: MirStmt): { readonly stmts: readonly Stmt[]; readonly tail: Expr | null } {
    const returnsUnit = this.returnsUnit();
    const asTail = (expr: Expr) => (returnsUnit ? { stmts: [statement(expr)], tail: null } : { stmts: [], tail: expr });
    switch (stmt.kind) {
      case "return":
        return { stmts: [], tail: this.returned(stmt.value) };
      case "if":
        return asTail(this.ifStmt(stmt, "last"));
      case "match":
        return asTail(this.match(stmt, "last"));
      case "block":
        return stmt.label === null ? asTail(this.block(stmt.body, "last")) : { stmts: this.stmt(stmt), tail: null };
      case "let":
      case "assign":
      case "eval":
      case "unwrap":
      case "loop":
      case "forRange":
      case "forEach":
      case "sortBy":
      case "break":
      case "continue":
      case "trap":
        return { stmts: this.stmt(stmt), tail: null };
      default:
        return unreachable(stmt, "statement");
    }
  }

  private returnsUnit(): boolean {
    const { cx, fn } = this.scope;
    return returnType(cx, fn, null) === null;
  }

  /** Null for a function without a value: the operand of its `return` has no effect. */
  private returned(value: Operand | null): Expr | null {
    if (this.returnsUnit()) return null;
    if (value === null) return this.scope.fail("a return without the value of the function");
    return this.scope.fn.retRef === null ? this.operands.value(value) : this.operands.lent(value);
  }

  // ---------------------------------------------------------------- statements

  private stmt(stmt: MirStmt): readonly Stmt[] {
    const { operands } = this;
    switch (stmt.kind) {
      case "let":
        return [this.letStmt(stmt)];
      case "assign": {
        const bound = lateBindingOf(stmt);
        // A reference local gets its one value: what it names is not written.
        const target = bound === null ? operands.place(stmt.place) : path(this.scope.local(bound.local));
        return [statement(assign(target, this.rvalues.expr(stmt.value)))];
      }
      case "eval":
        return this.evaluated(stmt.value);
      case "if":
        return [statement(this.ifStmt(stmt, "inner"))];
      case "match":
        return [statement(this.match(stmt, "inner"))];
      case "unwrap":
        return this.unwrap(stmt);
      case "loop": {
        const { body, label } = this.inside(stmt.label, "loop", stmt.body);
        return [statement(loop(body, label))];
      }
      case "forRange":
        return [this.forRange(stmt)];
      case "forEach":
        return [this.forEach(stmt)];
      case "sortBy":
        return [this.sortBy(stmt)];
      case "block": {
        if (stmt.label === null) return [statement(this.block(stmt.body, "inner"))];
        const { body, label } = this.inside(stmt.label, "block", stmt.body);
        return [statement({ ...body, label })];
      }
      case "break":
        return [statement(breakLoop(this.jump(stmt.label, "break")))];
      case "continue":
        return [statement(continueLoop(this.jump(stmt.label, "continue")))];
      case "return":
        return [statement(ret(this.returned(stmt.value)))];
      case "trap":
        return [statement(trapCall(stmt.reason, stmt.message && operands.lent(stmt.message)))];
      default:
        return unreachable(stmt, "statement");
    }
  }

  private letStmt({ local, value }: Of<"let">): Stmt {
    const { scope } = this;
    const { ty, binding } = scope.info(local);
    const given = value && this.rvalues.expr(value);
    const name = scope.local(local);
    return letStmt(scope.mutable(local) ? pat.bindMut(name) : name, given, boundType(scope.cx, ty, binding));
  }

  /** A value nobody takes. It is named by `_` where rustc would warn that it is unused. */
  private evaluated(value: Rvalue): readonly Stmt[] {
    const { scope } = this;
    // rustc cannot infer the type of an empty array or an absent option that nothing uses.
    const ty = value.kind === "rt" || value.kind === "aggregate" ? value.ty : value.kind === "array" ? scope.cx.types.array(value.elem) : null;
    const ignored = (expr: Expr) => [letStmt(pat.wildcard, expr, ty === null ? null : boundType(scope.cx, ty, "value"))];
    switch (value.kind) {
      case "call":
        return [discard(this.rvalues.expr(value))];
      case "rt":
        return rtOpInfo(value.op).pure || value.op === "host.random" ? ignored(this.rvalues.expr(value)) : [discard(this.rvalues.expr(value))];
      case "use":
        if (value.value.kind === "const") return [];
        // To drop a value that is bitwise copyable does nothing.
        return value.value.kind === "move" && !scope.cx.copy(value.value.place.ty) ? [discard(call("core::mem::drop", this.rvalues.expr(value)))] : ignored(this.rvalues.expr(value));
      case "unary":
      case "binary":
      case "cast":
      case "aggregate":
      case "array":
      case "take":
      case "replace":
      case "clone":
        return ignored(this.rvalues.expr(value));
      case "ref":
      case "await":
        return scope.fail(`"${value.kind}" evaluated for its effect`);
      default:
        return unreachable(value, "rvalue");
    }
  }

  private ifStmt(stmt: Of<"if">, position: Position): Expr {
    const cond = this.operands.value(stmt.cond);
    const then = this.block(stmt.then, position);
    if (stmt.else === null) return ifElse(cond, then);
    const orElse = this.block(stmt.else, position);
    // `else if` instead of a block around an `if`.
    const only = orElse.stmts.length === 0 ? orElse.tail : orElse.stmts.length === 1 && orElse.tail === null ? onlyExpr(orElse.stmts[0]) : null;
    return ifElse(cond, then, only?.kind === "if" ? only : orElse);
  }

  // ---------------------------------------------------------------- match and unwrap

  private match(stmt: Of<"match">, position: Position): Expr {
    const { scope } = this;
    const { cx } = scope;
    const covers = (arms: Of<"match">["arms"]) => coversEveryValue({ arms, scrutinee: stmt.scrutinee }, { types: cx.types, nominal: cx.program.types });
    const specific = stmt.arms.filter(({ pattern }) => pattern.kind !== "default");
    // rustc warns about a default no value reaches.
    const arms = withoutRepeatedTexts(specific.length < stmt.arms.length && covers(specific) ? specific : stmt.arms);
    const patterns = new Patterns(scope, this.operands, stmt.scrutinee, bindsOf(stmt));
    const bodyOf = ({ pattern, binds, body }: (typeof arms)[number]) => this.block(body, position, patterns.unboxed(pattern, binds));

    const [first, second] = arms;
    const binding = first !== undefined && (first.pattern.kind === "some" || first.pattern.kind === "variant");
    const open = !covers(arms);
    if (binding && arms.length === 1 && open) {
      return ifElse(letCond(patterns.pattern(first.pattern, first.binds), patterns.scrutinee()), bodyOf(first));
    }
    if (binding && arms.length === 2 && second !== undefined && (second.pattern.kind === "none" || second.pattern.kind === "default")) {
      const cond = letCond(patterns.pattern(first.pattern, first.binds), patterns.scrutinee());
      const then = bodyOf(first);
      const orElse = bodyOf(second);
      const empty = orElse.stmts.length === 0 && orElse.tail === null;
      return ifElse(cond, then, empty ? null : orElse);
    }
    // The pattern comes first: names are given in the order of the source.
    const written: MatchArm[] = arms.map((each) => arm(patterns.pattern(each.pattern, each.binds), onlyValue(bodyOf(each))));
    return match(patterns.scrutinee(), open ? [...written, arm(pat.wildcard, block([]))] : written);
  }

  private unwrap({ place, pattern, binds, trap }: Of<"unwrap">): readonly Stmt[] {
    const { scope } = this;
    const { cx } = scope;
    const patterns = new Patterns(scope, this.operands, place, binds);
    const certain = coversEveryValue({ arms: [{ pattern, binds, body: { stmts: [] } }], scrutinee: place }, { types: cx.types, nominal: cx.program.types });
    const target = patterns.pattern(pattern, binds);
    const bound = certain ? letStmt(target, patterns.scrutinee()) : letElse(target, patterns.scrutinee(), block([], trapCall(trap, null)));
    return [bound, ...patterns.unboxed(pattern, binds)];
  }

  // ---------------------------------------------------------------- loops

  private forRange(stmt: Of<"forRange">): Stmt {
    const { operands, scope } = this;
    const { from, to } = stmt;
    // A bound that is no constant gives the type of both. Of two constants one has it written:
    // rustc does not look for the type of the variable when a method is called on it.
    const form = from.kind === "const" && to.kind === "const" ? "receiver" : "typed";
    const bounds = range(operands.value(from, form), operands.value(to, "typed"));
    const variable = pat.bind(scope.local(stmt.local));
    const { body, label } = this.inside(stmt.label, "loop", stmt.body);
    return statement(forLoop(variable, stmt.reverse ? method(bounds, "rev") : bounds, body, label));
  }

  private forEach(stmt: Of<"forEach">): Stmt {
    const { scope } = this;
    const { item, index, source } = stmt;
    const elements = this.elements(source, item);
    const name = scope.local(item);
    const each = scope.mutable(item) ? pat.bindMut(name) : pat.bind(name);
    if (index === null) {
      const { body, label } = this.inside(stmt.label, "loop", stmt.body);
      return statement(forLoop(each, elements, body, label));
    }

    const { ty } = scope.info(index);
    const position = scope.local(index);
    const counted = method(elements.kind === "methodCall" ? elements : method(elements, "into_iter"), "enumerate");
    const isUsize = scope.cx.types.get(ty).kind === "usize";
    const converted = isUsize ? [] : [letStmt(position, cast(path(position), boundType(scope.cx, ty, "value")))];
    const pair = pat.tuple(!isUsize || !scope.mutable(index) ? pat.bind(position) : pat.bindMut(position), each);
    const { body, label } = this.inside(stmt.label, "loop", stmt.body, converted);
    return statement(forLoop(pair, counted, body, label));
  }

  /** The iterator over the elements the item asks for. */
  private elements(source: Operand, item: Of<"forEach">["item"]): Expr {
    const { operands, scope } = this;
    if (source.kind === "const" || source.kind === "read") return scope.fail("a loop over an operand that names no place");
    const { binding, ty } = scope.info(item);
    switch (binding) {
      case "value":
        if (source.kind === "move" || source.kind === "copy") return operands.value(source);
        if (!scope.cx.copy(ty)) return scope.fail("a loop that takes elements it is lent: the item needs a reference or a clone");
        return method(method(operands.receiver(source.place), "iter"), "copied");
      case "ref":
        return method(operands.receiver(source.place), "iter");
      case "mut":
        operands.lentMut(source);
        return method(operands.receiver(source.place), "iter_mut");
      default:
        return unreachable(binding, "binding");
    }
  }

  private sortBy({ target, a, b, result, body }: Of<"sortBy">): Stmt {
    const { scope, operands } = this;
    const params = [pat.bind(scope.local(a)), pat.bind(scope.local(b))];
    return discard(call(RUNTIME.sortBy, operands.borrowMut(target), closure(params, onlyValue(this.comparison(body, result)))));
  }

  /** The body of a comparison: the value its last statement gives the result, or the variable of the result. */
  private comparison(body: MirBlock, result: Of<"sortBy">["result"]): Block {
    const { scope } = this;
    const { stmts } = body;
    const last = stmts.at(-1);
    let assignments = 0;
    const isResult = (stmt: MirStmt) => stmt.kind === "assign" && stmt.place.base.kind === "local" && stmt.place.base.local === result && stmt.place.proj.length === 0;
    forEachStmt(body, (stmt) => void (assignments += isResult(stmt) ? 1 : 0));
    if (last?.kind === "assign" && isResult(last) && assignments === 1 && last.value.kind !== "use" && scope.reachable(last)) {
      const before = this.block({ stmts: stmts.slice(0, -1) }, "inner");
      const value = scope.within(last, () => this.rvalues.expr(last.value));
      return block([...before.stmts, ...value.before], value.written);
    }
    const name = scope.local(result);
    const declared = letStmt(scope.mutable(result) ? pat.bindMut(name) : name, null, boundType(scope.cx, scope.info(result).ty, "value"));
    return { ...this.block(body, "inner", [declared]), tail: path(name) };
  }

  // ---------------------------------------------------------------- labels

  /** The body of what a jump can name. The label is null when no jump inside writes it. */
  private inside(id: LabelId, kind: Target["kind"], stmts: MirBlock, first: readonly Stmt[] = []): { readonly body: Block; readonly label: string | null } {
    const target: Target = { label: id, kind, named: false };
    this.targets.push(target);
    const body = this.block(stmts, "inner", first);
    this.targets.pop();
    return { body, label: target.named ? this.scope.label(id) : null };
  }

  /** The label a jump has to write: none for the innermost loop. Inside a labelled block every jump writes one. */
  private jump(label: LabelId, kind: "break" | "continue"): string | null {
    const target = this.targets.findLast((each) => each.label === label) ?? this.scope.fail("a jump to a label that is not open");
    if (kind === "continue" && target.kind === "block") return this.scope.fail("a continue that names a block");
    if (target === this.targets.at(-1) && target.kind === "loop") return null;
    target.named = true;
    return this.scope.label(label);
  }
}

/** Texts that differ in halves of surrogate pairs alone are one text of the output, and the first arm takes it. */
function withoutRepeatedTexts(arms: Of<"match">["arms"]): Of<"match">["arms"] {
  const texts = new Set<string>();
  const isFirst = (value: MirConst): boolean => {
    if (value.kind !== "str") return true;
    const text = value.value.toWellFormed();
    return !texts.has(text) && texts.add(text).size > 0;
  };
  return arms.flatMap((each) => {
    const { pattern } = each;
    if (pattern.kind !== "const") return [each];
    const values = pattern.values.filter(isFirst);
    return values.length === 0 ? [] : [{ ...each, pattern: { ...pattern, values } }];
  });
}

/** A block of a value alone is that value. */
function onlyValue(body: Block): Expr {
  return body.stmts.length === 0 && body.tail !== null ? body.tail : body;
}

function onlyExpr(stmt: Stmt | undefined): Expr | null {
  return stmt?.kind === "expr" ? stmt.expr : null;
}
