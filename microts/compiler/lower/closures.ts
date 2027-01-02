/**
 * Closure values. A function value of the output is a variant of the sum of its closure
 * class: the variant names the function, its fields are the captured variables.
 *
 * - Creation reads each captured variable and builds the variant.
 * - A call goes through one *dispatch* function per class: a `match` whose arms call the
 *   members with the fields of the variant as their leading arguments. It is made when the
 *   first call needs it. A class with one member needs no test, and the member is called
 *   directly.
 * - A member is called in its value form. An argument is passed "mut" when some member
 *   writes through that parameter.
 * - A closure that writes its environment is called through a "mut" place, so the writes
 *   stay in the value the caller holds.
 *
 * Inside its own body a closure that refers to itself denotes the environment that runs:
 * the captured variables are bound to the leading parameters there, so creating the value
 * again reads those.
 */

import type { ClassMember } from "../analysis/closure-facts.ts";
import { op, proj, rv } from "../mir/construct.ts";
import type { Operand, Place } from "../mir/nodes.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { ClosureId, DefId, FnId, TyId } from "../support/ids.ts";
import { expectKind } from "../types/ty.ts";
import { type Arg, type BoundFn, type ParamAbi, target } from "./binding.ts";
import { FnCx } from "./context.ts";
import { paramSpecs } from "./instances.ts";
import { callFn, type Passed, passedTo } from "./invoke.ts";
import { writtenAbi } from "./optional-params.ts";
import type { Shared } from "./shared.ts";
import { returned } from "./stmt.ts";
import { refOf, valueOf } from "./targets.ts";
import { unsupported, within } from "./unsupported.ts";

/** How a value of a class is called. */
interface ClassAbi {
  readonly self: ParamAbi & { readonly kind: "value" | "mut" };
  readonly params: readonly ParamAbi[];
  readonly ret: TyId;
}

export class ClosureValues {
  private readonly abis = new Map<ClosureId, ClassAbi>();
  private readonly dispatches = new Map<ClosureId, FnId>();
  /** Dispatch functions without a body, in the order of their creation. */
  private pending: ClosureId[] = [];

  constructor(private readonly shared: Shared) {}

  /** The value of the function `def` in the class `cls`, with the variables it captures as they are here. */
  create(cx: FnCx, cls: ClosureId, def: DefId): Operand {
    const { tys } = this.shared;
    const ty = tys.sumOf(cls);
    const fields = tys.environment(def).map(({ local, name }): readonly [string, Operand] => {
      const binding = cx.lookup(local);
      if (binding.kind === "static") return bug(`the closure "${this.shared.nameOf(def)}" stores a function that has no value`);
      return [name, valueOf(cx, binding)];
    });
    return cx.temp(ty, rv.sum(ty, tys.variantOf(cls, def), fields));
  }

  /** Calls a value of a class. `self` is a location when the class writes its environment, or a value made for the call. */
  call(cx: FnCx, cls: ClosureId, self: Arg, args: readonly Arg[]): Operand {
    const { members } = this.shared.closures.classes.get(cls);
    const abi = this.abi(cls);
    const [only, other] = members;
    const at = refOf(cx, self);
    if (only !== undefined && other === undefined && at.kind === "target" && at.steps.length === 0) {
      return this.callMember(cx, cls, only, at.base, args);
    }
    return callFn(cx, this.dispatch(cls), [{ abi: abi.self, arg: at }, ...this.passed(abi, args)]);
  }

  /** The dispatch function of a class. */
  dispatch(cls: ClosureId): FnId {
    let fn = this.dispatches.get(cls);
    if (fn === undefined) {
      const { b, types, tys, program, closures } = this.shared;
      const abi = this.abi(cls);
      const sum = b.types.sums.get(expectKind(types.get(tys.sumOf(cls)), "sum").def);
      // The parameters are named like those of the first member.
      const [first] = closures.classes.get(cls).members;
      const model = first === undefined ? null : program.defs.get(first.def);
      const names = model?.kind === "fn" ? model.params.map(({ local }) => program.locals.get(local).name) : [];
      fn = b.declareFn({
        name: `${sum.name}.call`,
        role: "dispatch",
        params: [...paramSpecs(abi.self, "self", types.bool), ...abi.params.flatMap((param, i) => paramSpecs(param, names[i] ?? `arg${i}`, types.bool))],
        ret: abi.ret,
      });
      this.dispatches.set(cls, fn);
      this.pending.push(cls);
    }
    return fn;
  }

  /** Writes the bodies of the requested dispatch functions. They can request further instances. Says whether there was one. */
  drain(): boolean {
    const pending = this.pending;
    this.pending = [];
    for (const cls of pending) this.build(cls);
    return pending.length > 0;
  }

  private abi(cls: ClosureId): ClassAbi {
    let abi = this.abis.get(cls);
    if (abi === undefined) {
      const { closures, types, tys, alias } = this.shared;
      const { members, params: trees, result, ownState } = closures.classes.get(cls);
      const fn = expectKind(types.get(tys.fnTypeOf(cls)), "fn");
      if (fn.async) return unsupported("a call of an async function value");
      const writesSelf = ownState || members.some(({ kind, def }) => kind === "lambda" && alias.writesEnvironment(def));
      const params = fn.params.map((param, i): ParamAbi => {
        const ty = tys.ty(param, trees[i] ?? { kind: "none" });
        const isWritten = members.some(({ kind, def }) => kind !== "extern" && alias.paramMode(def, i) === "mut");
        return isWritten ? writtenAbi(this.shared, ty) : { kind: "value", ty };
      });
      abi = { self: { kind: writesSelf ? "mut" : "value", ty: tys.sumOf(cls) }, params, ret: tys.ty(fn.ret, result) };
      this.abis.set(cls, abi);
    }
    return abi;
  }

  private passed(abi: ClassAbi, args: readonly Arg[]): readonly Passed[] {
    if (args.length !== abi.params.length) bug(`a call passes ${args.length} arguments for ${abi.params.length} parameters`);
    return abi.params.map((param, i) => ({ abi: param, arg: args[i] ?? null }));
  }

  /** Calls one member with the environment the variant at `self` holds. */
  private callMember(cx: FnCx, cls: ClosureId, member: ClassMember, self: Place, args: readonly Arg[]): Operand {
    const { shared } = this;
    const { def, kind } = member;
    if (kind === "extern") return unsupported(`the extern function "${shared.nameOf(def)}" as a value`);
    const variant = shared.tys.variantOf(cls, def);
    const captures = shared.tys.environment(def).map(({ local, name }) => ({ local, binding: target(cx.f.project(self, proj.variantField(variant, name))) }));
    const bound: BoundFn = kind === "lambda" ? { kind: "lambda", def, captures } : { kind: "function", def };
    const instance = shared.instances.request(bound, args.map(() => null), "value");
    return callFn(cx, instance.fn, passedTo(instance, args));
  }

  private build(cls: ClosureId): void {
    const { b, closures, program } = this.shared;
    const { members } = closures.classes.get(cls);
    const abi = this.abi(cls);
    const f = b.fnBuilder(this.dispatch(cls));
    f.define(() => {
      // No function reaches the class, so nothing runs a call through it.
      if (members.length === 0) return f.trap("unreachable");
      // The context has no source variables: every argument is a parameter of the dispatch function.
      const cx = new FnCx(this.shared, f, { kind: "value", ty: abi.ret });
      const self = f.local(f.param(0));
      const args = this.parameters(cx, abi);
      const arms = members.map((member) => ({
        pattern: { kind: "variant" as const, name: this.shared.tys.variantOf(cls, member.def) },
        body: () => {
          within(program.defs.get(member.def).span, () => f.ret(returned(cx, this.callMember(cx, cls, member, self, args))));
        },
      }));
      f.match(self, arms, { exhaustive: true });
    });
  }

  private parameters({ f }: FnCx, abi: ClassAbi): readonly Arg[] {
    let next = 1;
    const local = () => f.local(f.param(next++));
    return abi.params.map((param): Arg => {
      switch (param.kind) {
        case "value":
        case "mut":
          return target(local());
        case "optional":
          return { kind: "optional", ty: param.ty, present: op.read(local()), payload: target(local()), stored: true };
        case "static":
          return bug("a class has no bound parameter");
        default:
          return unreachable(param, "parameter convention");
      }
    });
  }
}
