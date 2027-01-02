// Right-hand sides: one expression per MIR rvalue.

import { unreachable } from "../../support/assert.ts";
import type { FnId, MirLocalId, TyId } from "../../support/ids.ts";
import type { AggregateField, AggregateKind, Operand, Place, Rvalue } from "../../mir/nodes.ts";
import { samePlace } from "../../mir/dataflow-places.ts";
import { operandType, placesOverlap } from "../../mir/place.ts";
import { rtOpInfo, rtParamMode } from "../../mir/rtops.ts";
import type { Expr } from "./ast.ts";
import { array, call, init, letStmt, macroBrackets, path, ref, structLit } from "./build.ts";
import { boundType, nominalName, sumField, variantPath, wrapped } from "./emit-types.ts";
import { tupleValue } from "./emit-const.ts";
import { binaryExpr, castExpr, unaryExpr } from "./emit-operator.ts";
import type { Operands } from "./emit-place.ts";
import type { FnScope } from "./emit-scope.ts";
import { method } from "./rust-methods.ts";
import { forEachCall } from "./rust-walk.ts";
import { RUNTIME, RUNTIME_ABI, type RtSite } from "./runtime-abi.ts";
import { copiedText } from "./text-forms.ts";

type Of<K extends Rvalue["kind"]> = Extract<Rvalue, { readonly kind: K }>;

/** An operation that gives a value and does nothing else. */
function isPlain(value: Rvalue): boolean {
  switch (value.kind) {
    case "rt":
      return rtOpInfo(value.op).pure;
    case "use":
    case "unary":
    case "binary":
    case "cast":
    case "aggregate":
    case "array":
    case "ref":
    case "clone":
      return true;
    case "call":
    case "take":
    case "replace":
    case "await":
      return false;
    default:
      return unreachable(value, "rvalue");
  }
}

/** Statements besides `let`, `assign` and `eval` do not contain an rvalue. */
export class Rvalues {
  constructor(
    private readonly scope: FnScope,
    private readonly operands: Operands,
  ) {}

  /** `dropped`: nothing takes the value. */
  expr(value: Rvalue, dropped = false): Expr {
    const expr = this.written(value, dropped);
    // The operands are places and constants, so each call below is a part of the operation.
    if (isPlain(value)) forEachCall(expr, (call) => void this.scope.facts.plain.add(call));
    return expr;
  }

  private written(value: Rvalue, dropped: boolean): Expr {
    const { scope, operands } = this;
    const { cx } = scope;
    switch (value.kind) {
      case "use":
        return operands.value(value.value);
      case "unary":
        return unaryExpr(scope, operands, value);
      case "binary":
        return binaryExpr(scope, operands, value);
      case "cast":
        return castExpr(scope, operands, value);
      case "aggregate":
        return this.aggregate(value.ty, value.how, value.fields);
      case "array":
        cx.prelude.add(value.items.length === 0 ? "Vec" : "vec");
        return value.items.length === 0 ? call("Vec::new") : macroBrackets("vec", value.items.map((item) => operands.value(item, "free")));
      case "call":
        return this.call(value.fn, value.args);
      case "rt":
        return this.rt(value, dropped);
      case "ref":
        return value.mutable ? operands.borrowMut(value.place) : operands.borrow(value.place);
      case "take":
        cx.needs.need("default", value.place.ty);
        return call(RUNTIME.take, operands.borrowMut(value.place));
      case "replace": {
        const given = this.apart(value.value, [value.place]);
        return call("core::mem::replace", operands.borrowMut(value.place), given ?? operands.value(value.value, "free"));
      }
      case "clone":
        return this.clone(value.value);
      case "await":
        return scope.fail("an await, which the task lowering replaces");
      default:
        return unreachable(value, "rvalue");
    }
  }

  // ---------------------------------------------------------------- aggregates and copies

  private aggregate(ty: TyId, how: AggregateKind, fields: readonly AggregateField[]): Expr {
    const { scope, operands } = this;
    const { cx } = scope;
    const { structs, sums } = cx.program.types;
    const values = () => fields.map((field) => operands.value(field.value));
    const only = () => {
      const [field] = fields;
      return field === undefined ? scope.fail("an aggregate without its field") : operands.value(field.value);
    };
    const kind = cx.types.get(ty);
    switch (how.kind) {
      case "struct": {
        if (kind.kind !== "object") return scope.fail("a struct of another type");
        const parts = structs.get(kind.shape).fields;
        return structLit(nominalName(cx, ty), this.named(ty, fields, parts, (name) => cx.names.field(kind.shape, name)));
      }
      case "union":
        return call(variantPath(cx, ty, how.variant), only());
      case "sum": {
        if (kind.kind !== "sum") return scope.fail("a variant of another type");
        const target = variantPath(cx, ty, how.variant);
        const parts = sums.get(kind.def).variants.find(({ name }) => name === how.variant)?.fields ?? [];
        return parts.length === 0 ? path(target) : structLit(target, this.named(ty, fields, parts, (name) => sumField(cx, ty, how.variant, name)));
      }
      case "tuple":
        return tupleValue(cx, ty, values());
      case "fixed":
        return array(values());
      case "some":
        return call("Some", cx.boxedOption(ty) ? call(RUNTIME.newLink, only()) : only());
      case "newtype":
        return call(nominalName(cx, ty), only());
      default:
        return unreachable(how, "aggregate kind");
    }
  }

  private named(owner: TyId, fields: readonly AggregateField[], parts: readonly { readonly name: string; readonly ty: TyId; readonly boxed: boolean }[], rustName: (name: string) => string) {
    return fields.map(({ name, value }) => {
      const part = parts.find((other) => other.name === name);
      if (name === null || part === undefined) return this.scope.fail(`an aggregate with the unknown field "${name}"`);
      return init(rustName(name), wrapped(this.scope.cx.links.storage(owner, part), this.operands.value(value)));
    });
  }

  /** A copy the ownership pass asked for. A text and an array are copied from what is lent: a `Str` and a slice. */
  private clone(operand: Operand): Expr {
    const { scope, operands } = this;
    const { cx } = scope;
    const ty = operandType(operand);
    if (operand.kind === "const" || operand.kind === "read") return scope.fail("a clone of an operand that names no place");
    cx.needs.need("clone", ty);
    const { kind } = cx.types.get(ty);
    if (kind === "str") return copiedText(operands.borrow(operand.place));
    return method(operands.receiver(operand.place), kind === "array" ? "to_vec" : "clone");
  }

  // ---------------------------------------------------------------- calls

  /** The capabilities of the callee come first, then the arguments by the binding of each parameter. */
  private call(id: FnId, args: readonly Operand[]): Expr {
    const { scope, operands } = this;
    const { cx } = scope;
    const callee = cx.program.fns.get(id);
    if (callee.body === null) return scope.fail(`a call of the extern function "${callee.name}", which the Rust emitter does not have yet`);
    const caps = callee.caps.map(({ cap, mode }) => {
      if (mode === "exclusive" && scope.capMode(cap) === "shared") return scope.fail(`"${callee.name}" writes the capability "${cx.names.cap(cap)}", which the function holds shared`);
      return path(cx.names.cap(cap));
    });
    const bindings = callee.params.map((param: MirLocalId) => callee.locals.get(param).binding);
    const written = args.flatMap((arg, i) => (bindings[i] === "mut" && arg.kind === "borrowMut" ? [arg.place] : []));
    const passed = args.map((arg, i) => {
      switch (bindings[i]) {
        case "value":
          return this.apart(arg, written) ?? operands.value(arg);
        case "ref":
          return this.apartLent(arg, written) ?? operands.lent(arg);
        case "mut":
          return operands.lentMut(arg);
        case undefined:
          return scope.fail(`"${callee.name}" has no parameter ${i}`);
        default:
          return unreachable(bindings[i], "binding");
      }
    });
    return call(cx.names.fn(id), ...caps, ...passed);
  }

  /**
   * Rust evaluates the arguments from left to right, and an exclusive reference among them
   * is in use from there on. MIR reads every operand before the call begins: a copied
   * operand inside a place the call writes is read into a variable first. Null for an
   * operand that can stay where it is.
   */
  private apart(operand: Operand, written: readonly Place[]): Expr | null {
    if (operand.kind !== "copy" || !written.some((place) => placesOverlap(place, operand.place))) return null;
    const { scope, operands } = this;
    const name = scope.temporary("value");
    scope.before.push(letStmt(name, operands.value(operand), boundType(scope.cx, operand.place.ty, "value")));
    return path(name);
  }

  private apartLent(operand: Operand, written: readonly Place[]): Expr | null {
    const value = this.apart(operand, written);
    return value && ref(value);
  }

  // ---------------------------------------------------------------- runtime operations

  private rt({ op, args, ty }: Of<"rt">, dropped: boolean): Expr {
    const { scope, operands } = this;
    const { cx } = scope;
    const emission = RUNTIME_ABI[op];
    if (emission.kind === "later") return scope.fail(`the operation "${op}" belongs to the wave "${emission.wave}", which the Rust emitter does not have yet`);
    const written = args.flatMap((arg, i) => (rtParamMode(op, i) === "mut" && arg.kind === "borrowMut" ? [arg.place] : []));
    const operand = (i: number) => args[i] ?? scope.fail(`"${op}" has no operand ${i}`);
    const pass = (i: number, lent = (given: Operand) => operands.lentText(given)): Expr => {
      const mode = rtParamMode(op, i);
      switch (mode) {
        case "copy":
        case "own":
          return this.apart(operand(i), written) ?? operands.value(operand(i), "free");
        case "ref":
          return this.apartLent(operand(i), written) ?? lent(operand(i));
        case "mut":
          return operands.lentMut(operand(i));
        case null:
          return scope.fail(`"${op}" takes no operand ${i}`);
        default:
          return unreachable(mode, "operand mode");
      }
    };
    const site: RtSite = {
      types: cx.types,
      args,
      ty,
      dropped,
      arg: (i) => pass(i),
      given: (i) => pass(i, (operand) => operands.given(operand)),
      value: (i, form) => operands.value(operand(i), form),
      receiver: (i) => {
        const given = operand(i);
        return given.kind === "const" ? scope.fail("a method call on a constant") : operands.receiver(given.place);
      },
      receiverMut: (i) => {
        const given = operand(i);
        operands.lentMut(given);
        return given.kind === "const" ? scope.fail("a method call on a constant") : operands.receiver(given.place);
      },
      lentOption: (i) => this.lentOption(operand(i)),
      samePlace: (a, b) => {
        const [x, y] = [operand(a), operand(b)];
        return x.kind !== "const" && y.kind !== "const" && samePlace(x.place, y.place);
      },
      host: () => {
        const host = [...cx.program.caps].find(({ kind }) => kind.kind === "host") ?? scope.fail("the program has no host capability");
        const needed = rtOpInfo(op).caps.some(({ cap, mode }) => cap === "host" && mode === "exclusive");
        if (needed && scope.capMode(host.id) === "shared") return scope.fail("the host is held shared");
        scope.capMode(host.id);
        return path(cx.names.cap(host.id));
      },
      boxedOption: (id) => cx.boxedOption(id),
      need: (trait, id) => cx.needs.need(trait, id),
    };
    const expr = emission.emit(site);
    const [target] = args;
    if (target?.kind === "borrowMut" && cx.types.get(target.place.ty).kind === "array") scope.facts.onVec.add(expr);
    return expr;
  }

  private lentOption(operand: Operand): Expr {
    const { scope, operands } = this;
    if (operand.kind === "const") return operand.value.kind === "none" ? path("None") : scope.fail("an option that is another constant");
    return method(operands.receiver(operand.place), scope.cx.boxedOption(operand.place.ty) ? "as_deref" : "as_ref");
  }
}
