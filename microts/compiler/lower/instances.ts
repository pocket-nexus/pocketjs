/**
 * The MIR functions of source functions, made on demand from a work list.
 *
 * One source function has one MIR function per *instance*. An instance is identified by
 *
 * - the definition;
 * - its form: a place function that is called directly returns the indices of the place,
 *   and as a member of a closure class or an export it returns the value (`result.ts`);
 * - the function bound to each non-escaping parameter, where a call binds one statically.
 *   Inside the instance a call of the parameter is a direct call.
 *
 * **Captured variables.** A static lambda has no run-time value, so its code takes the
 * variables it captures as leading parameters, and so does an instance with such a lambda
 * bound to a parameter. Captures are merged by variable: the leading parameters are one
 * per distinct variable, in the order in which the called function, then its bindings
 * mention them. Two captures are the same variable when they are the same binding object
 * of the calling function. A `LocalId` does not say that: a lambda bound to a parameter of
 * the function that owns its variables captures those of an outer activation, which are
 * parameters of the inner one. The pattern of equal variables is part of the identity.
 *
 * The closure analysis bounds the nesting of bindings, so a program has finitely many
 * instances. An instance has its id from the first request on: a recursive call finds it.
 */

import type { HirBlock, HirFnDef } from "../hir/nodes.ts";
import type { ParamSpec } from "../mir/builder.ts";
import { op } from "../mir/construct.ts";
import type { FnBuilder } from "../mir/fn-builder.ts";
import type { MirFnRole } from "../mir/nodes.ts";
import { bug, unreachable } from "../support/assert.ts";
import { type DefId, type FnId, type Id, IndexVec, type LocalId, type MirLocalId } from "../support/ids.ts";
import { Interner } from "../support/intern.ts";
import { type Words, wordOps } from "../types/keys.ts";
import { type Arg, type BoundFn, type ParamAbi, target, type VarBinding } from "./binding.ts";
import { FnCx } from "./context.ts";
import { writtenAbi } from "./optional-params.ts";
import { type FnForm, type ResultAbi, resultAbi } from "./result.ts";
import type { Shared } from "./shared.ts";
import { NotImplemented, unsupported } from "./unsupported.ts";

/** A MIR function with what a call of it has to pass. */
export interface Instance {
  readonly fn: FnId;
  /** The variables the code captures, as the calling function binds them, with how each is passed. */
  readonly leading: readonly { readonly abi: ParamAbi; readonly arg: Arg }[];
  /** How each parameter of the source function is passed. */
  readonly params: readonly ParamAbi[];
  readonly result: ResultAbi;
}

/** The part of an instance that does not depend on the calling function. */
interface Code {
  readonly fn: FnId;
  readonly leading: readonly ParamAbi[];
  readonly params: readonly ParamAbi[];
  readonly result: ResultAbi;
}

/** One captured variable of a request. */
interface Slot {
  readonly binding: Arg;
  /** A source variable it is captured as; gives the name and the type. */
  readonly local: LocalId;
  /** Some lambda writes the variable, or needs to see it written. */
  written: boolean;
}

interface Pending {
  readonly def: HirFnDef;
  readonly code: Code;
  readonly slots: readonly Slot[];
  readonly callee: BoundFn;
  readonly statics: readonly (BoundFn | null)[];
  /** The position of each variable of the calling function among the slots. */
  readonly slotOf: ReadonlyMap<VarBinding, number>;
}

type InstanceId = Id<"Instance">;

export class Instances {
  private readonly keys = new Interner<Words, InstanceId>(wordOps);
  /** Grows together with `keys`. */
  private readonly codes = new IndexVec<InstanceId, Code>();
  private pending: Pending[] = [];
  private readonly gaps: NotImplemented["gaps"][number][] = [];

  constructor(
    private readonly shared: Shared,
    /** Lowers the body of a function into the open block of its context, with the return at its end. */
    private readonly lowerBody: (cx: FnCx, body: HirBlock) => void,
  ) {}

  /**
   * The instance a call needs. `statics` has an entry per parameter: the function the call
   * binds to it, or null when the call passes a value.
   */
  request(callee: BoundFn, statics: readonly (BoundFn | null)[], form: FnForm): Instance {
    const def = this.source(callee.def);
    const slots: Slot[] = [];
    const slotOf = new Map<VarBinding, number>();
    const collect = (fn: BoundFn) => this.collect(fn, slots, slotOf);
    // A function whose result is a value has one form.
    const actual: FnForm = this.shared.alias.result(def.id).kind === "place" ? form : "value";
    const key: Words = [
      actual === "direct" ? 1 : 0,
      ...collect(callee),
      ...statics.flatMap((fn) => (fn === null ? [0] : [1, ...collect(fn)])),
      ...slots.map(({ binding }) => (binding.kind === "optional" ? 1 : 0)),
    ];
    const id = this.keys.intern(key);
    if (!this.codes.has(id)) this.codes.push(this.create({ def, callee, statics, slots, slotOf }, actual));
    const code = this.codes.get(id);
    const leading = slots.map(({ binding }, i) => ({ arg: binding, abi: code.leading[i] ?? bug("a captured variable without a parameter") }));
    return { fn: code.fn, leading, params: code.params, result: code.result };
  }

  /** The function that runs the top-level statements of a module. */
  moduleInit(id: DefId): FnId {
    return this.request({ kind: "function", def: id }, [], "value").fn;
  }

  /** Lowers the bodies of every requested instance, and of those the bodies request. */
  drain(): void {
    while (this.pending.length > 0) {
      const batch = this.pending;
      this.pending = [];
      for (const next of batch) this.build(next);
    }
  }

  /** How a parameter that holds a value is passed. */
  paramAbi(def: HirFnDef, index: number): ParamAbi {
    const { alias, tys } = this.shared;
    const param = def.params[index] ?? bug(`${def.name} has no parameter ${index}`);
    const ty = tys.local(param.local);
    return alias.paramMode(def.id, index) === "value" ? { kind: "value", ty } : writtenAbi(this.shared, ty);
  }

  // Requests

  private source(id: DefId): HirFnDef {
    const def = this.shared.program.defs.get(id);
    if (def.kind === "externFn") return unsupported(`a call of the extern function "${def.name}"`);
    if (def.kind !== "fn") return bug(`"${def.name}" is not a function`);
    if (def.async) return unsupported(`the async function "${def.name}"`, def.span);
    if (def.role === "sfc-setup") return unsupported(`the component "${def.name}"`, def.span);
    return def;
  }

  /** Enters the variables of a function into the slots and returns the function as words. */
  private collect(fn: BoundFn, slots: Slot[], slotOf: Map<VarBinding, number>): Words {
    if (fn.kind === "function") return [0, fn.def];
    const captures = fn.captures.flatMap(({ local, binding }) => {
      if (binding.kind === "static") return [1, ...this.collect(binding.fn, slots, slotOf)];
      let index = slotOf.get(binding);
      if (index === undefined) {
        index = slots.push({ binding, local, written: false }) - 1;
        slotOf.set(binding, index);
      }
      const slot = slots[index] ?? bug("a captured variable without a slot");
      slot.written ||= this.writes(fn.def, local);
      return [0, index];
    });
    return [1, fn.def, fn.captures.length, ...captures];
  }

  /** Whether the code of a lambda reaches a captured variable through a "mut" parameter. */
  private writes(lambda: DefId, local: LocalId): boolean {
    const { closures, alias, tys } = this.shared;
    const facts = closures.lambda(lambda);
    if (facts.kind !== "escaping") return alias.captureMode(lambda, local) === "mut";
    const storage = facts.captures.find((capture) => capture.local === local)?.storage;
    return storage === "own" || (alias.writesEnvironment(lambda) && tys.isAggregate(tys.local(local)));
  }

  private create(request: Omit<Pending, "code">, form: FnForm): Code {
    const { def, statics, slots, callee } = request;
    const leading = slots.map((slot) => this.slotAbi(slot));
    const params = def.params.map((_, i): ParamAbi => ((statics[i] ?? null) === null ? this.paramAbi(def, i) : { kind: "static" }));
    const result = resultAbi(this.shared, def.id, form);
    const { locals } = this.shared.program;
    const named = (abi: ParamAbi, local: LocalId) => paramSpecs(abi, locals.get(local).name, this.shared.types.bool);
    const fn = this.shared.b.declareFn({
      name: this.instanceName(callee, statics, form),
      role: roleOf(def),
      params: [...slots.flatMap(({ local }, i) => named(leading[i] ?? bug("a slot without a convention"), local)), ...def.params.flatMap(({ local }, i) => named(params[i] ?? bug("a parameter without a convention"), local))],
      ret: result.ty,
      origin: { def: def.id, span: def.span },
    });
    const code: Code = { fn, leading, params, result };
    this.pending.push({ ...request, code });
    return code;
  }

  private slotAbi({ binding, local, written }: Slot): ParamAbi {
    const mode = written ? "mut" : "value";
    if (binding.kind === "optional") return { kind: "optional", mode, flag: mode, ty: binding.ty, payload: binding.payload.ty };
    return { kind: mode, ty: this.shared.tys.local(local) };
  }

  /** `map[double]`, and `.value` for the value form of a place function. */
  private instanceName(callee: BoundFn, statics: readonly (BoundFn | null)[], form: FnForm): string {
    const { nameOf, alias } = this.shared;
    const bound = statics.flatMap((fn) => (fn === null ? [] : [nameOf(fn.def)]));
    const bindings = bound.length === 0 ? "" : `[${bound.join(", ")}]`;
    const suffix = form === "value" && alias.result(callee.def).kind === "place" ? ".value" : "";
    return `${nameOf(callee.def)}${bindings}${suffix}`;
  }

  // Bodies

  private build({ def, code, slots, slotOf, callee, statics }: Pending): void {
    const f = this.shared.b.fnBuilder(code.fn);
    const cx = new FnCx(this.shared, f, code.result);
    const params = new ParamReader(f);
    // The slots come first. The order of the parameters is that of `create`.
    const variables = slots.map((_, i) => params.take(code.leading[i] ?? bug("a slot without a convention")));
    const inside = (fn: BoundFn): BoundFn => {
      if (fn.kind === "function") return fn;
      const captures = fn.captures.map(({ local, binding }) => ({ local, binding: rebound(binding) }));
      return { ...fn, captures };
    };
    const rebound = (binding: VarBinding): VarBinding =>
      binding.kind === "static" ? { kind: "static", fn: inside(binding.fn) } : (variables[slotOf.get(binding) ?? -1] ?? bug("a captured variable without a parameter"));
    const own = inside(callee);
    if (own.kind === "lambda") for (const { local, binding } of own.captures) cx.bindOwn(local, binding);
    for (const [i, { local }] of def.params.entries()) {
      const fn = statics[i] ?? null;
      cx.bindOwn(local, fn !== null ? { kind: "static", fn: inside(fn) } : params.take(code.params[i] ?? bug("a parameter without a convention")));
    }
    // The other functions are lowered too, so that every construct that is missing is reported.
    this.attempt(f, () => f.define(() => this.lowerBody(cx, def.body)));
  }

  private attempt(f: FnBuilder, build: () => void): void {
    try {
      build();
    } catch (error) {
      if (!(error instanceof NotImplemented)) throw error;
      this.gaps.push(...error.at(f.span).gaps);
    }
  }

  /** Stops when a function has a construct without a lowering. */
  assertComplete(): void {
    // A generic function and a function with function parameters are lowered more than once.
    const first = new Map(this.gaps.map((gap) => [`${gap.what} ${gap.span?.file}:${gap.span?.start}`, gap] as const));
    if (first.size > 0) throw new NotImplemented([...first.values()]);
  }
}

/** Gives the MIR parameters of a function out in order. */
class ParamReader {
  private next = 0;

  constructor(private readonly f: FnBuilder) {}

  take(abi: ParamAbi): Arg {
    switch (abi.kind) {
      case "value":
      case "mut":
        return target(this.f.local(this.local()));
      case "optional": {
        const present = op.read(this.f.local(this.local()));
        return { kind: "optional", ty: abi.ty, present, payload: target(this.f.local(this.local())), stored: true };
      }
      case "static":
        return bug("a bound parameter has no MIR parameter");
      default:
        return unreachable(abi, "parameter convention");
    }
  }

  private local(): MirLocalId {
    return this.f.param(this.next++);
  }
}

/** The MIR parameters that stand for one source variable. */
export function paramSpecs(abi: ParamAbi, name: string, bool: ParamSpec["ty"]): readonly ParamSpec[] {
  switch (abi.kind) {
    case "static":
      return [];
    case "value":
    case "mut":
      return [{ name, ty: abi.ty, binding: abi.kind }];
    case "optional":
      return [
        { name: `${name}Present`, ty: bool, binding: abi.flag },
        { name, ty: abi.payload, binding: abi.mode },
      ];
    default:
      return unreachable(abi, "parameter convention");
  }
}

function roleOf({ role }: HirFnDef): MirFnRole {
  switch (role) {
    case "function":
    case "method":
    case "constructor":
      return "function";
    case "lambda":
    case "thunk":
      return "closure";
    case "module-init":
      return "module-init";
    case "sfc-setup":
      return unsupported("a Vue component");
    default:
      return unreachable(role, "function role");
  }
}
