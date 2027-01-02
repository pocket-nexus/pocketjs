// Evaluation of rvalues.

import { bug, unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { LiteralValue } from "../types/keys.ts";
import { isNumeric } from "../types/ty.ts";
import { type Calls, type Result, valueResult } from "./interp-call.ts";
import { type Frame, laterWave, type Machine } from "./interp-machine.ts";
import { applyBinary, applyUnary, convertNumber } from "./interp-num.ts";
import type { Location } from "./interp-memory.ts";
import { rtImpl } from "./interp-rt/index.ts";
import type { RtUse } from "./interp-rt/op.ts";
import { countPure, countUpdate, sizeOf } from "./interp-steps.ts";
import { expectNumeric, expectValue, seq, some, type Value } from "./interp-value.ts";
import type { MirBinaryOp, Operand, Rvalue } from "./nodes.ts";
import { operandType } from "./place.ts";
import { type RtOp, rtParamMode } from "./rtops.ts";

type Of<K extends Rvalue["kind"]> = Extract<Rvalue, { readonly kind: K }>;

export class Rvalues {
  constructor(
    private readonly machine: Machine,
    private readonly calls: Calls,
  ) {}

  /** The value an rvalue yields; an rvalue that yields a reference declares a reference local and has none. */
  value(frame: Frame, rvalue: Rvalue): Value {
    const result = this.evaluate(frame, rvalue);
    return result.kind === "value" ? result.value : bug(`the rvalue "${rvalue.kind}" yields a reference where a value is stored`);
  }

  evaluate(frame: Frame, rvalue: Rvalue): Result {
    switch (rvalue.kind) {
      case "call":
        return this.calls.call(frame, rvalue.fn, rvalue.args);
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
        return machine.value(frame, rvalue.value);
      case "unary":
        return applyUnary(rvalue.op, machine.value(frame, rvalue.value), machine.types.get(operandType(rvalue.value)));
      case "binary": {
        const left = machine.value(frame, rvalue.left);
        const right = machine.value(frame, rvalue.right);
        return this.binary(rvalue.op, left, right, operandType(rvalue.left));
      }
      case "cast":
        return this.cast(machine.value(frame, rvalue.value), operandType(rvalue.value), rvalue.to);
      case "aggregate":
        return this.aggregate(frame, rvalue);
      case "array":
        machine.steps.spend(rvalue.items.length);
        return seq(rvalue.items.map((item) => machine.value(frame, item)));
      case "rt":
        return this.rt(frame, rvalue);
      case "await":
        return laterWave(`a wait for "${rvalue.wait.kind}"`, "task");
      case "take": {
        const empty = machine.types.defaultOf(rvalue.place.ty);
        machine.steps.spend(sizeOf(empty));
        return machine.exchange(machine.locate(frame, rvalue.place), empty);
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

  private rt(frame: Frame, { op, args, ty }: Of<"rt">): Value {
    const { machine } = this;
    const impl = rtImpl(op);
    if (impl.kind === "later") return laterWave(`the operation "${op}"`, impl.wave);
    const height = frame.loans.length;
    let target: Location | null = null;
    const references: Location[] = [];
    const values: Value[] = [];
    for (const [i, arg] of args.entries()) {
      switch (rtParamMode(op, i)) {
        case "mut":
          target = machine.referent(frame, arg, true);
          references.push(target);
          break;
        case "ref":
          values.push(this.lend(frame, arg, references));
          break;
        case "copy":
        case "own":
          values.push(machine.value(frame, arg));
          break;
        case null:
          return bug(`"${op}" takes no operand ${i}`);
      }
    }
    for (const at of references) machine.ownership?.use(at.via, at);
    const use: RtUse = { types: machine.types, host: machine.host, args: args.map(operandType), ty };
    const result = this.perform(op, impl, target, values, use);
    machine.closeScope(frame, height);
    return result;
  }

  private perform(op: RtOp, impl: Exclude<ReturnType<typeof rtImpl>, { readonly kind: "later" }>, target: Location | null, values: readonly Value[], use: RtUse): Value {
    const { machine } = this;
    switch (impl.kind) {
      case "pure":
        return countPure(op, values, machine.steps, () => impl.run(values, use));
      case "update": {
        if (target === null) return bug("an operation that changes its first operand has none");
        const before = machine.load(target);
        const { value, result } = countUpdate(op, before, values, machine.steps, () => impl.run(before, values, use));
        machine.store(target, value);
        return result;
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
