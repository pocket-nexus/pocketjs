// The type of an rvalue, and whether its operands fit it.

import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import { isInteger, isNonData, isNumeric, isPlaceOnly, type Ty } from "../types/ty.ts";
import type { AggregateField, MirBinaryOp, MirFn, MirStmt, MirUnaryOp, MirWait, Operand, Rvalue } from "./nodes.ts";
import { operandType, unionMember } from "./place.ts";
import type { MirRule, VerifyContext } from "./verify-report.ts";
import { RT_RESULT_RULES, staticsProblem } from "./verify-rt.ts";

type Of<K extends Rvalue["kind"]> = Extract<Rvalue, { readonly kind: K }>;

/** A field an aggregate must have; the name is null for a positional kind. */
interface ExpectedField {
  readonly name: string | null;
  readonly ty: TyId;
}

/** The rvalues of one statement. */
export class RvalueTyping {
  constructor(
    private readonly cx: VerifyContext,
    private readonly fn: MirFn,
    private readonly stmt: MirStmt,
  ) {}

  /** The type of the value; null when it is not known, after a report or for a wait whose result has no rule. */
  typeOf(value: Rvalue): TyId | null {
    switch (value.kind) {
      case "use":
        return operandType(value.value);
      case "clone":
        return this.clone(operandType(value.value));
      case "unary":
        return this.unary(value.op, operandType(value.value));
      case "binary":
        return this.binary(value.op, operandType(value.left), operandType(value.right));
      case "cast":
        return this.cast(operandType(value.value), value.to);
      case "aggregate":
        return this.aggregate(value);
      case "array":
        return this.array(value);
      case "call": {
        const callee = this.cx.program.fns.get(value.fn);
        this.args(callee, value.args);
        return callee.async ? this.cx.types.task(callee.ret) : callee.ret;
      }
      case "rt":
        return this.rt(value);
      case "await":
        return this.wait(value.wait);
      case "ref":
        return value.place.ty;
      case "take":
        return this.take(value.place.ty);
      case "replace":
        return this.replace(value.place.ty, operandType(value.value));
      default:
        return unreachable(value, "rvalue");
    }
  }

  private bad(rule: MirRule, message: string): null {
    this.cx.report(rule, message, this.fn, this.stmt);
    return null;
  }

  private show(ty: TyId): string {
    return this.cx.show(ty);
  }

  /** Whether a value of the type can be copied bit by bit; null when the type facts do not answer. */
  private copyable(ty: TyId): boolean | null {
    const { facts, types } = this.cx;
    return facts === null || isPlaceOnly(types.get(ty)) ? null : facts.copy(ty);
  }

  private clone(ty: TyId): TyId {
    if (this.copyable(ty) === true) this.bad("clone-type", `a clone of ${this.show(ty)}, which is bitwise copyable`);
    return ty;
  }

  private take(ty: TyId): TyId {
    const { facts, types } = this.cx;
    const kind = types.get(ty);
    // The type facts answer for data only. A cell, a view and a task have no neutral value.
    const hasDefault = facts === null || (!isNonData(kind) && !isPlaceOnly(kind) && facts.defaultable(ty));
    if (!hasDefault) this.bad("take-default", `a take leaves the default of ${this.show(ty)}, which has none`);
    return ty;
  }

  private replace(ty: TyId, given: TyId): TyId {
    if (given !== ty) this.bad("value-type", `a value of the type ${this.show(given)} replaces one of the type ${this.show(ty)}`);
    return ty;
  }

  private unary(op: MirUnaryOp, operand: TyId): TyId | null {
    return unaryTakes(op, this.cx.types.get(operand)) ? operand : this.bad("operator-type", `"${op}" does not take ${this.show(operand)}`);
  }

  private binary(op: MirBinaryOp, left: TyId, right: TyId): TyId | null {
    if (left !== right) return this.bad("operator-type", `"${op}" has operands of the types ${this.show(left)} and ${this.show(right)}`);
    const result = binaryResult(op, this.cx.types.get(left));
    if (result === null) return this.bad("operator-type", `"${op}" does not take ${this.show(left)}`);
    return result === "bool" ? this.cx.types.bool : left;
  }

  private cast(from: TyId, to: TyId): TyId | null {
    const { types } = this.cx;
    const source = types.get(from);
    const target = types.get(to);
    const fromEnum = source.kind === "enum" && isInteger(target) && types.enumDef(source.def).variants.every((v) => Number.isInteger(v));
    if ((isNumeric(source) && isNumeric(target)) || fromEnum) return to;
    return this.bad("cast-type", `there is no cast from ${this.show(from)} to ${this.show(to)}`);
  }

  private aggregate({ ty, how, fields }: Of<"aggregate">): TyId | null {
    const expected = this.expectedFields(ty, how);
    if (expected === null) return null;
    if (fields.length !== expected.length) return this.bad("aggregate-type", `${this.show(ty)} has ${expected.length} fields here, not ${fields.length}`);
    for (const [i, want] of expected.entries()) {
      const given: AggregateField | undefined = want.name === null ? fields[i] : fields.find((f) => f.name === want.name);
      const what = want.name === null ? `the field ${i}` : `the field "${want.name}"`;
      if (given === undefined) return this.bad("aggregate-type", `${what} of ${this.show(ty)} is missing`);
      if (given.name !== want.name) return this.bad("aggregate-type", `${what} of ${this.show(ty)} has a name`);
      const found = operandType(given.value);
      if (found !== want.ty) return this.bad("aggregate-type", `${what} of ${this.show(ty)} has the type ${this.show(want.ty)}, not ${this.show(found)}`);
    }
    return ty;
  }

  /** Null after a report. */
  private expectedFields(id: TyId, how: Of<"aggregate">["how"]): readonly ExpectedField[] | null {
    const { types, program } = this.cx;
    const nominal = program.types;
    const ty = types.get(id);
    const positional = (...tys: readonly TyId[]) => tys.map((part) => ({ name: null, ty: part }));
    const unfit = () => this.bad("aggregate-type", `an aggregate of the kind "${how.kind}" does not make ${this.show(id)}`);
    switch (how.kind) {
      case "struct":
        return ty.kind === "object" ? nominal.structs.get(ty.shape).fields : unfit();
      case "union": {
        if (ty.kind !== "union") return unfit();
        const member = unionMember(types, nominal, ty.def, how.variant);
        return member === undefined ? this.bad("aggregate-type", `${this.show(id)} has no variant "${how.variant}"`) : positional(member);
      }
      case "sum": {
        if (ty.kind !== "sum") return unfit();
        const variant = nominal.sums.get(ty.def).variants.find((v) => v.name === how.variant);
        return variant === undefined ? this.bad("aggregate-type", `${this.show(id)} has no variant "${how.variant}"`) : variant.fields;
      }
      case "tuple":
        return ty.kind === "tuple" ? positional(...ty.elems) : unfit();
      case "fixed":
        return ty.kind === "fixed" ? Array.from({ length: ty.len }, () => ({ name: null, ty: ty.elem })) : unfit();
      case "some":
        return ty.kind === "option" ? positional(ty.inner) : unfit();
      case "newtype":
        return ty.kind === "newtype" ? positional(types.newtype(ty.def).base) : unfit();
      default:
        return unreachable(how, "aggregate kind");
    }
  }

  private array({ elem, items }: Of<"array">): TyId {
    for (const [i, item] of items.entries()) {
      const ty = operandType(item);
      if (ty !== elem) this.bad("array-type", `the item ${i} of an array of ${this.show(elem)} has the type ${this.show(ty)}`);
    }
    return this.cx.types.array(elem);
  }

  /** The arguments of a call or of an `until` predicate. */
  private args(callee: MirFn, args: readonly Operand[]): void {
    const { params } = callee;
    if (args.length !== params.length) {
      this.bad("call-type", `"${callee.name}" has ${params.length} parameters, not ${args.length}`);
      return;
    }
    for (const [i, param] of params.entries()) {
      // The two lists have one length.
      const found = operandType(args[i] as Operand);
      const { ty, optional } = callee.locals.get(param);
      const at = this.cx.types.get(ty);
      if (optional === true && at.kind === "option" && found === at.inner) continue;
      if (found !== ty) this.bad("call-type", `the parameter ${i} of "${callee.name}" has the type ${this.show(ty)}, not ${this.show(found)}`);
    }
  }

  private rt({ op, args, tyArgs, statics, ty }: Of<"rt">): TyId | null {
    const { params, rest } = this.cx.rtInfo(op);
    if (args.length < params.length || (rest === null && args.length > params.length)) {
      return this.bad("rt-args", `"${op}" takes ${rest === null ? "" : "at least "}${params.length} operands, not ${args.length}`);
    }
    const arity = staticsProblem(op, statics);
    if (arity !== null) return this.bad("rt-args", `"${op}" ${arity}`);
    const given = args.map(operandType);
    const rule = RT_RESULT_RULES[op];
    const { program, types, facts } = this.cx;
    const problem = rule?.({ program, types, facts, args: given, tyArgs, statics, ty, show: (id) => this.show(id) }) ?? null;
    if (problem !== null) return this.bad("rt-type", `"${op}": ${problem}`);
    for (const [i, arg] of given.entries()) {
      if ((params[i] ?? rest) === "copy" && this.copyable(arg) === false) return this.bad("rt-type", `"${op}": operand ${i} is a bitwise copy, and ${this.show(arg)} has none`);
    }
    return ty;
  }

  private wait(wait: MirWait): TyId | null {
    const { types, program } = this.cx;
    const number = (operand: Operand, what: string) => {
      const ty = operandType(operand);
      if (!isNumeric(types.get(ty))) this.bad("await-type", `${what} is a number, not ${this.show(ty)}`);
    };
    const resultOf = (operand: Operand) => {
      const ty = operandType(operand);
      const task = types.get(ty);
      return task.kind === "task" ? task.result : this.bad("await-type", `a wait for a task has an operand of the type ${this.show(ty)}`);
    };
    switch (wait.kind) {
      case "frames":
        number(wait.count, "a count of frames");
        return types.unit;
      case "after":
        number(wait.ms, "a duration");
        return types.unit;
      case "until": {
        const predicate = program.fns.get(wait.fn);
        this.args(predicate, wait.args);
        if (predicate.ret !== types.bool || predicate.async) this.bad("await-type", `"${predicate.name}" is not a predicate: it does not return a bool`);
        return types.unit;
      }
      case "task":
        return resultOf(wait.task);
      // The result is a union whose definition is a matter of the library: not checked.
      case "join":
        resultOf(wait.task);
        return null;
      // `all([a, b])` gives the tuple of the results.
      case "all": {
        const results = wait.members.map((member) => this.wait(member));
        const known = results.filter((result) => result !== null);
        return known.length === results.length ? types.tuple(known) : null;
      }
      // The members are checked; how the result names the one that settled is not.
      case "any":
        for (const member of wait.members) this.wait(member);
        return null;
      case "flush":
        return types.unit;
      // Both are started as a task: an animation by a runtime operation, a request by a call of an async extern function.
      case "animation":
        return resultOf(wait.animation);
      case "request":
        return resultOf(wait.request);
      default:
        return unreachable(wait, "wait");
    }
  }
}

function unaryTakes(op: MirUnaryOp, ty: Ty): boolean {
  switch (op) {
    case "not":
      return ty.kind === "bool";
    case "neg":
      return isNumeric(ty);
    case "bitNot":
      return isInteger(ty);
    default:
      return unreachable(op, "unary operator");
  }
}

/** Whether the result is a bool or has the type of the operands; null when the operator does not take the type. */
function binaryResult(op: MirBinaryOp, ty: Ty): "bool" | "operand" | null {
  switch (op) {
    case "add":
    case "sub":
    case "mul":
      return isNumeric(ty) ? "operand" : null;
    case "div":
    case "rem":
      return ty.kind === "float" ? "operand" : null;
    case "bitAnd":
    case "bitOr":
    case "bitXor":
    case "shl":
    case "shr":
    case "ushr":
      return isInteger(ty) ? "operand" : null;
    case "eq":
    case "ne":
    case "lt":
    case "le":
    case "gt":
    case "ge":
      return isNumeric(ty) || ty.kind === "bool" || ty.kind === "enum" ? "bool" : null;
    default:
      return unreachable(op, "binary operator");
  }
}
