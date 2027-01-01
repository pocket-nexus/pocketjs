// Small programs for the verifier tests. A case builds a program that is well formed
// except for one thing.

import { type FnBuilder, MirBuilder } from "../../../microts/compiler/mir/builder.ts";
import type { FnSpec, ParamSpec } from "../../../microts/compiler/mir/builder.ts";
import type { CapMode, MirEntry, MirFn, MirPhase, MirProgram, SolidReactionInfo } from "../../../microts/compiler/mir/nodes.ts";
import type { MirRule, VerifyOptions } from "../../../microts/compiler/mir/verify.ts";
import type { CapId, CellId, FnId, MirLocalId, ReactionId, TyId, UnitId } from "../../../microts/compiler/support/ids.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";

/** A program that breaks one rule, possibly several times. */
export interface Case {
  readonly rule: MirRule;
  readonly name: string;
  /** A part of the message of the first issue. */
  readonly says: string;
  readonly build: (k: Kit) => MirProgram;
  readonly options?: VerifyOptions;
}

export const SOLID: SolidReactionInfo = { dialect: "solid", firstRun: "immediate", explicitDeps: false, defer: false };

export class Kit {
  readonly t = new TypeInterner();
  readonly b = new MirBuilder(this.t, "solid");

  /** The program with an empty entry function. */
  finish(phase: MirPhase = "built", entry: Partial<MirEntry> = {}): MirProgram {
    const program = this.b.finish({ init: this.entry("init"), ...entry });
    program.phase = phase;
    return program;
  }

  entry(name: string): FnId {
    return this.b.addFn({ name, role: "entry", ret: this.t.unit }, () => {});
  }

  /** A program with one function `f`. */
  body(
    fill: (f: FnBuilder, ...params: MirLocalId[]) => void,
    { params = [], ret = this.t.unit, async = false, phase = "built" }: { params?: readonly TyId[]; ret?: TyId; async?: boolean; phase?: MirPhase } = {},
  ): MirProgram {
    this.fn({ name: "f", params: params.map((ty, i) => ({ name: `p${i}`, ty })), ret, async }, fill);
    return this.finish(phase);
  }

  fn(spec: Omit<FnSpec, "role" | "ret"> & Partial<Pick<FnSpec, "role" | "ret">>, fill: (f: FnBuilder, ...params: MirLocalId[]) => void = () => {}): FnId {
    return this.b.addFn({ role: "function", ret: this.t.unit, ...spec }, fill);
  }

  /** A module unit with its setup and dispose functions. */
  module(name = "main"): UnitId {
    const unit = this.b.declareUnit({ name, kind: "module", parent: null, storage: { kind: "singleton" } });
    this.defineUnit(unit);
    return unit;
  }

  defineUnit(unit: UnitId): void {
    const { name } = this.b.units.get(unit);
    const ref = this.t.unitref(unit);
    const setup = this.b.addFn({ name: `${name}.setup`, role: "unit-setup", ret: ref }, (f) => f.trap("unreachable"));
    const dispose = this.fn({ name: `${name}.dispose`, role: "unit-dispose", params: [{ name: "self", ty: ref }] });
    this.b.defineUnit(unit, { setup, dispose });
  }

  child(parent: UnitId, name: string): UnitId {
    const unit = this.b.declareUnit({ name, kind: "component", parent: { unit: parent, via: "child" }, storage: { kind: "singleton" } });
    this.defineUnit(unit);
    return unit;
  }

  plain(unit: UnitId, name: string, ty: TyId): CellId {
    return this.b.addCell({ name, unit, ty, kind: { kind: "plain" } });
  }

  /** A reaction whose body returns `ret`. */
  reaction(unit: UnitId, role: "memo" | "effect" | "region", ret: TyId = this.t.unit): ReactionId {
    const name = `${role}${this.b.reactions.length}`;
    const body = this.fn({ name, role: "reaction", params: this.self(unit), ret }, (f) => f.trap("unreachable"));
    return this.b.addReaction({ name, unit, role, body, info: SOLID });
  }

  /** The parameter of a function that a unit instance owns. */
  self(unit: UnitId): ParamSpec[] {
    return [{ name: "self", ty: this.t.unitref(unit) }];
  }

  capOf(unit: UnitId): CapId {
    return this.b.units.get(unit).cap;
  }

  uses(fn: FnId, ...caps: readonly (readonly [CapId, CapMode])[]): void {
    this.b.fns.get(fn).caps = caps.map(([cap, mode]) => ({ cap, mode }));
  }
}

export function params(...tys: readonly TyId[]): ParamSpec[] {
  return tys.map((ty, i) => ({ name: `p${i}`, ty }));
}

export function fnNamed(program: MirProgram, name: string): MirFn {
  for (const fn of program.fns) if (fn.name === name) return fn;
  throw new Error(`no function ${name}`);
}
