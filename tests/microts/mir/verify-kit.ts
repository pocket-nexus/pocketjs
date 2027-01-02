// Small programs for the verifier tests. A case builds a program that is well formed
// except for one thing.

import { type FnBuilder, MirBuilder } from "../../../microts/compiler/mir/builder.ts";
import type { FnSpec, ParamSpec } from "../../../microts/compiler/mir/builder.ts";
import type { CapMode, CellKind, MirEntry, MirFn, MirPhase, MirProgram, SolidReactionInfo, UnitKind, UnitStorage } from "../../../microts/compiler/mir/nodes.ts";
import type { MirRule, VerifyOptions } from "../../../microts/compiler/mir/verify.ts";
import type { CapId, CellId, FnId, MirLocalId, ReactionId, TyId, UnitId } from "../../../microts/compiler/support/ids.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";

/** A program without an issue that comes close to breaking the rule. */
export interface Accepted {
  readonly rule: MirRule;
  readonly name: string;
  readonly build: (k: Kit) => MirProgram;
  readonly options?: VerifyOptions;
}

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

interface BodyOptions {
  /** A type stands for a "value" parameter that is not mutable. */
  readonly params?: readonly (TyId | Omit<ParamSpec, "name">)[];
  readonly ret?: TyId;
  readonly async?: boolean;
  readonly phase?: MirPhase;
}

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

  /** A dispatch function of the entry table: the number and the instance, then `more`. */
  dispatchEntry(name: string, more: readonly TyId[] = []): FnId {
    return this.b.addFn({ name, role: "entry", params: params(this.t.u32, this.t.instance(), ...more), ret: this.t.unit }, () => {});
  }

  /** A program with one function `f`. */
  body(
    fill: (f: FnBuilder, ...params: MirLocalId[]) => void,
    { params = [], ret = this.t.unit, async = false, phase = "built" }: BodyOptions = {},
  ): MirProgram {
    const named = params.map((param, i) => ({ name: `p${i}`, ...(typeof param === "number" ? { ty: param } : param) }));
    if (async) this.task({ name: "f", params: named, ret }, fill);
    else this.fn({ name: "f", params: named, ret }, fill);
    return this.finish(phase);
  }

  fn(spec: Omit<FnSpec, "role" | "ret"> & Partial<Pick<FnSpec, "role" | "ret">>, fill: (f: FnBuilder, ...params: MirLocalId[]) => void = () => {}): FnId {
    return this.b.addFn({ role: "function", ret: this.t.unit, ...spec }, fill);
  }

  /** An async function with its task, in a module unit of its own. `fill` receives the parameters after the instance. */
  task(spec: Pick<FnSpec, "name" | "params" | "ret">, fill: (f: FnBuilder, ...params: MirLocalId[]) => void = () => {}): FnId {
    const unit = this.module(`${spec.name}.module`);
    const fn = this.fn({ ...spec, role: "task-start", async: true, params: [...this.self(unit), ...(spec.params ?? [])] }, (f, _self, ...rest) => fill(f, ...rest));
    this.b.addTask({ name: spec.name, unit, fn, result: spec.ret });
    return fn;
  }

  /** A module unit with its setup and dispose functions. */
  module(name = "main"): UnitId {
    return this.unit(name, "module", null);
  }

  component(name: string, storage: UnitStorage = { kind: "arena" }): UnitId {
    return this.unit(name, "component", null, storage);
  }

  unit(name: string, kind: UnitKind, lexical: UnitId | null, storage: UnitStorage = { kind: "singleton" }): UnitId {
    const unit = this.b.declareUnit({ name, kind, lexical, storage });
    this.defineUnit(unit);
    return unit;
  }

  defineUnit(unit: UnitId): void {
    const { name, lexical } = this.b.units.get(unit);
    const ref = this.t.unitref(unit);
    const outer = lexical === null ? [] : [{ name: "outer", ty: this.t.unitref(lexical) }];
    const setup = this.b.addFn({ name: `${name}.setup`, role: "unit-setup", params: outer, ret: ref }, (f) => f.trap("unreachable"));
    const dispose = this.fn({ name: `${name}.dispose`, role: "unit-dispose", params: this.self(unit) });
    this.b.defineUnit(unit, { setup, dispose });
  }

  plain(unit: UnitId, name: string, ty: TyId): CellId {
    return this.b.addCell({ name, unit, ty, kind: { kind: "plain" } });
  }

  cell(unit: UnitId, name: string, ty: TyId, kind: CellKind): CellId {
    return this.b.addCell({ name, unit, ty, kind });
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

/** A parameter the case has declared. */
export function must(local: MirLocalId | undefined): MirLocalId {
  if (local === undefined) throw new Error("the case declares no such parameter");
  return local;
}

export function fnNamed(program: MirProgram, name: string): MirFn {
  for (const fn of program.fns) if (fn.name === name) return fn;
  throw new Error(`no function ${name}`);
}
