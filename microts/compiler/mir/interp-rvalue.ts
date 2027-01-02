// Evaluation of rvalues.

import { bug, unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { LiteralValue } from "../types/keys.ts";
import { isNumeric } from "../types/ty.ts";
import { type Result, valueResult } from "./interp-call.ts";
import { type Frame, laterWave, type Machine } from "./interp-machine.ts";
import { applyBinary, applyUnary, convertNumber } from "./interp-num.ts";
import type { Location } from "./interp-memory.ts";
import { rtImpl } from "./interp-rt/index.ts";
import type { RtUse, Update } from "./interp-rt/op.ts";
import { sameObject } from "./interp-identity-copy.ts";
import { checkOperands, fillingOf } from "./interp-identity-rt.ts";
import { countPure, countUpdate, sizeOf } from "./interp-steps.ts";
import { expectNumeric, expectValue, seq, some, type Value } from "./interp-value.ts";
import type { Makes, MirBinaryOp, Operand, Rvalue } from "./nodes.ts";
import { operandType } from "./place.ts";
import { type RtOp, rtParamMode } from "./rtops.ts";

type Of<K extends Rvalue["kind"]> = Extract<Rvalue, { readonly kind: K }>;

export class Rvalues {
  constructor(private readonly machine: Machine) {}

  /** A call is not evaluated here: interp-body.ts runs the callee. */
  evaluate(frame: Frame, rvalue: Exclude<Rvalue, Of<"call">>): Result {
    switch (rvalue.kind) {
      case "ref":
        return { kind: "reference", at: this.machine.locate(frame, rvalue.place) };
      case "use":
      case "unary":
      case "binary":
      case "cast":
      case "aggregate":
      case "array":
      case "rt":
      case "await":
      case "take":
      case "replace":
      case "clone":
        return valueResult(this.plain(frame, rvalue));
      default:
        return unreachable(rvalue, "rvalue");
    }
  }

  private plain(frame: Frame, rvalue: Exclude<Rvalue, Of<"call" | "ref">>): Value {
    const { machine } = this;
    switch (rvalue.kind) {
      case "use":
        return this.making(frame, machine.value(frame, rvalue.value), rvalue.makes);
      case "unary":
        return applyUnary(rvalue.op, machine.value(frame, rvalue.value), machine.types.get(operandType(rvalue.value)));
      case "binary": {
        const left = machine.value(frame, rvalue.left);
        const right = machine.value(frame, rvalue.right);
        return this.binary(rvalue.op, left, right, operandType(rvalue.left));
      }
      case "cast":
        return this.cast(machine.value(frame, rvalue.value), operandType(rvalue.value), rvalue.to);
      case "aggregate": {
        const value = this.aggregate(frame, rvalue);
        return this.making(frame, machine.identity?.made(value) ?? value, rvalue.makes);
      }
      case "array":
        machine.steps.spend(rvalue.items.length);
        return this.array(rvalue.items.map((item) => machine.value(frame, item)));
      case "rt":
        return this.rt(frame, rvalue);
      case "await":
        return laterWave(`a wait for "${rvalue.wait.kind}"`, "task");
      case "take": {
        const empty = machine.types.defaultOf(rvalue.place.ty);
        machine.steps.spend(sizeOf(empty));
        return machine.take(machine.locate(frame, rvalue.place), empty);
      }
      case "replace": {
        const at = machine.locate(frame, rvalue.place);
        return machine.exchange(at, machine.value(frame, rvalue.value));
      }
      case "clone":
        if (machine.types.copyable(operandType(rvalue.value))) machine.discipline().violation("a bitwise copyable value is cloned");
        machine.discipline();
        return machine.lent(frame, rvalue.value);
      default:
        return unreachable(rvalue, "rvalue");
    }
  }

  /** The value with the object that JavaScript has for it. */
  private making(frame: Frame, value: Value, makes: Makes | undefined): Value {
    const { identity } = this.machine;
    if (identity === null || makes === undefined) return value;
    switch (makes.kind) {
      case "array":
        return identity.newArray(value);
      case "deep":
        return identity.fresh(value);
      case "same":
      case "content": {
        const noted = this.machine.noteOf(frame, makes.note) ?? bug(`the note @${makes.note} has no object`);
        return makes.kind === "same" ? sameObject(value, noted.held) : identity.refilled(value, noted.held);
      }
      default:
        return unreachable(makes, "what an rvalue makes");
    }
  }

  private array(items: readonly Value[]): Value {
    return this.machine.identity?.made(seq(items)) ?? seq(items);
  }

  /** Two variants of an enum compare as the literals they stand for, as in JavaScript. */
  private binary(op: MirBinaryOp, left: Value, right: Value, ty: TyId): Value {
    const { types } = this.machine;
    const def = types.get(ty);
    if (def.kind !== "enum") return applyBinary(op, left, right, def);
    const literal = (value: Value): LiteralValue => types.literal(ty, expectValue(value, "enum").variant);
    return applyBinary(op, literal(left), literal(right), def);
  }

  private cast(value: Value, from: TyId, to: TyId): Value {
    const { types } = this.machine;
    const source = types.get(from);
    const target = types.get(to);
    if (source.kind === "enum") {
      const literal = types.literal(from, expectValue(value, "enum").variant);
      if (typeof literal !== "number" || !Number.isInteger(literal)) return bug(`a cast of the literal ${String(literal)} to a number`);
      return convertNumber(BigInt(literal), types.get(types.interner.i64), target);
    }
    if (!isNumeric(source)) return bug(`a cast from a type of the kind "${source.kind}"`);
    return convertNumber(expectNumeric(value), source, target);
  }

  private aggregate(frame: Frame, { ty, how, fields }: Of<"aggregate">): Value {
    const { machine } = this;
    const values = fields.map((field) => machine.value(frame, field.value));
    const only = (): Value => (values.length === 1 && values[0] !== undefined ? values[0] : bug(`an aggregate of the kind "${how.kind}" has ${values.length} fields`));
    const byName = (expected: number) => {
      const named = new Map(fields.map(({ name }, i) => [name ?? bug(`a field of an aggregate of the kind "${how.kind}" has no name`), values[i] as Value]));
      return named.size === expected && fields.length === expected ? named : bug(`an aggregate of the kind "${how.kind}" has ${fields.length} fields, not ${expected}`);
    };
    switch (how.kind) {
      case "struct":
        return { kind: "struct", fields: byName(machine.types.structFields(ty).length) };
      case "union":
        return { kind: "union", variant: how.variant, member: only() };
      case "sum":
        return { kind: "sum", variant: how.variant, fields: byName(machine.types.sumFields(ty, how.variant).length) };
      case "tuple":
      case "fixed":
        return seq(values);
      case "some":
        return some(only());
      case "newtype":
        return { kind: "newtype", value: only() };
      default:
        return unreachable(how, "aggregate kind");
    }
  }

  private rt(frame: Frame, { op, args, ty, makes }: Of<"rt">): Value {
    const { machine } = this;
    const impl = rtImpl(op);
    if (impl.kind === "later") return laterWave(`the operation "${op}"`, impl.wave);
    const height = frame.loans.length;
    let target: Location | null = null;
    const references: Location[] = [];
    const values: Value[] = [];
    const positions: number[] = [];
    for (const [i, arg] of args.entries()) {
      const mode = rtParamMode(op, i);
      switch (mode) {
        case "mut":
          target = machine.referent(frame, arg, true);
          references.push(target);
          break;
        case "ref":
          positions.push(i);
          values.push(this.lend(frame, arg, references));
          break;
        case "copy":
        case "own":
          positions.push(i);
          values.push(machine.value(frame, arg));
          break;
        case null:
          return bug(`"${op}" takes no operand ${i}`);
        default:
          return unreachable(mode, "mode of an operand");
      }
    }
    for (const at of references) machine.ownership?.use(at.via, at);
    if (machine.identity !== null) checkOperands(machine.identity, op, values.map((value, i) => ({ index: positions[i] ?? i, value })));
    const use: RtUse = { types: machine.types, host: machine.host, args: args.map(operandType), ty };
    const result = this.perform(op, impl, target, values, use, makes?.kind === "deep");
    machine.closeScope(frame, height);
    return makes?.kind === "deep" ? result : this.making(frame, result, makes);
  }

  /** `isFilled`: the operation stores a copy of its value at each position. */
  private perform(op: RtOp, impl: Exclude<ReturnType<typeof rtImpl>, { readonly kind: "later" }>, target: Location | null, values: readonly Value[], use: RtUse, isFilled: boolean): Value {
    const { machine } = this;
    const { identity } = machine;
    const filling = identity !== null && isFilled ? fillingOf(op, values) : null;
    const operands = filling?.operands ?? values;
    switch (impl.kind) {
      case "pure": {
        const made = countPure(op, operands, machine.steps, () => impl.run(operands, use));
        const result = filling?.copies.apart(made) ?? made;
        // A default has no object in JavaScript, and its parts have none either.
        return identity === null ? result : op === "val.default" ? identity.adopted(result) : identity.made(result);
      }
      case "update": {
        if (target === null) return bug("an operation that changes its first operand has none");
        const before = machine.load(target);
        // The text of a variable is a value: an operation on it is an assignment.
        if (identity !== null && typeof before === "object") identity.opened(before, target);
        const change = (own: Value): Update => {
          const made = impl.run(own, operands, use);
          return filling === null ? made : { ...made, value: filling.copies.apart(made.value) };
        };
        const after = countUpdate(op, before, operands, machine.steps, () => change(before));
        if (identity !== null && typeof before === "object") return identity.update(target, before, after, change, machine.pass);
        machine.store(target, after.value);
        return after.result;
      }
      default:
        return unreachable(impl, "runtime operation");
    }
  }

  /** The value of an operand that an operation reads through a reference. */
  private lend(frame: Frame, arg: Operand, references: Location[]): Value {
    const at = this.machine.referent(frame, arg, false);
    references.push(at);
    return this.machine.load(at);
  }
}
