// Places and operands. What an operand may do with its place was decided by the ownership
// pass: a mode the binding of the base does not allow is a defect of the program, and the
// emitter stops instead of adding a copy.

import { unreachable } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import type { Operand, Place, Projection } from "../../mir/nodes.ts";
import { expectKind } from "../../types/ty.ts";
import type { Expr } from "./ast.ts";
import { call, cast, deref, field, index, lit, path, ref, refMut, ty as rust } from "./build.ts";
import { constExpr, hollowValue, isLentStatic, type NumberForm } from "./emit-const.ts";
import type { FnScope } from "./emit-scope.ts";
import { isHeld } from "./held.ts";
import { RUNTIME } from "./runtime-abi.ts";
import { givenText, lentCapped, lentText, literal } from "./text-forms.ts";

/**
 * How an expression stands for a place: it is the place, or it is a reference to it, or
 * the box of a link that holds the value, or the `Str` of a text.
 */
type Via = "direct" | "shared" | "exclusive" | "box" | "text";

interface RustPlace {
  readonly expr: Expr;
  readonly via: Via;
}

export class Operands {
  constructor(private readonly scope: FnScope) {}

  // Operands

  /** An operand as an owned value. */
  value(operand: Operand, form: NumberForm = "typed"): Expr {
    const { scope } = this;
    switch (operand.kind) {
      case "const":
        return constExpr(scope.cx, operand.value, operand.ty, form);
      case "copy":
        if (!scope.cx.copy(operand.place.ty)) return scope.fail("a copy of a value that is not bitwise copyable: it needs a clone");
        return this.place(operand.place);
      case "move":
        return this.moved(operand.place);
      case "borrow":
      case "borrowMut":
        return scope.fail("a reference where a value of its own is needed: it needs a clone");
      case "read":
        return scope.fail("an operand without a mode");
      default:
        return unreachable(operand, "operand");
    }
  }

  /** An operand as a shared reference, which for a text is a `Str`. */
  lent(operand: Operand): Expr {
    return this.shared(operand, "lent");
  }

  /** The same for a function of the runtime over texts, which takes one with a capacity as a `Str` too. */
  lentText(operand: Operand): Expr {
    const { types } = this.scope.cx;
    if (operand.kind !== "borrow") return this.lent(operand);
    const ty = types.get(operand.place.ty);
    if (ty.kind !== "cap" || types.get(ty.inner).kind !== "str") return this.lent(operand);
    const { expr, via } = this.resolve(operand.place);
    return lentCapped(via === "direct" ? expr : deref(expr));
  }

  /** An operand as a reference for a generic function, which takes one to a value of any type. */
  given(operand: Operand): Expr {
    return this.shared(operand, "given");
  }

  private shared(operand: Operand, as: "lent" | "given"): Expr {
    switch (operand.kind) {
      case "const":
        return operand.value.kind === "str" ? literal(operand.value.value, as) : ref(constExpr(this.scope.cx, operand.value, operand.ty, "free"));
      case "copy":
      case "move":
      case "borrow":
        return as === "lent" ? this.borrow(operand.place) : this.reference(operand.place);
      case "borrowMut":
        return this.scope.fail("an exclusive reference where a shared one is taken");
      case "read":
        return this.scope.fail("an operand without a mode");
      default:
        return unreachable(operand, "operand");
    }
  }

  /** An operand as an exclusive reference. */
  lentMut(operand: Operand): Expr {
    return operand.kind === "borrowMut" ? this.borrowMut(operand.place) : this.scope.fail("an argument that is written is not an exclusive reference");
  }

  private moved(place: Place): Expr {
    const { scope } = this;
    const { base, proj } = place;
    if (base.kind !== "local" || scope.info(base.local).binding !== "value") return scope.fail("a move out of a place the function does not own: it needs a take, a replace or a clone");
    if (proj.some((step) => step.kind === "index") && !scope.cx.copy(place.ty)) return scope.fail("a move out of an element: it needs a take, a replace or a clone");
    if (!scope.cx.copy(place.ty) && isHeld(scope.cx, scope.fn, place)) return this.emptied(place);
    const taken = this.place(place);
    if (!scope.cx.copy(place.ty)) scope.facts.moves.add(taken);
    return taken;
  }

  /** The value of a place in a link or a nest, where a hollow one stays. */
  emptied(place: Place): Expr {
    const { scope } = this;
    const hollow = hollowValue(scope.cx, place.ty) ?? scope.fail("a move of a value whose type has none");
    return call("core::mem::replace", this.borrowMut(place), hollow);
  }

  // Places

  /** The place itself, which can be read, matched and assigned. */
  place(place: Place): Expr {
    const { expr, via } = this.resolve(place);
    return via === "direct" ? expr : deref(expr);
  }

  /** A shared reference to the place, which for a text is a `Str`. */
  borrow(place: Place): Expr {
    if (this.scope.cx.types.get(place.ty).kind !== "str") return this.reference(place);
    const { expr, via } = this.resolve(place);
    return via === "text" ? expr : lentText(via === "direct" ? expr : deref(expr));
  }

  /** A reference to the value at the place, whatever its type is. */
  private reference(place: Place): Expr {
    const { expr, via } = this.resolve(place);
    if (via === "text") return givenText(expr);
    return via === "shared" ? expr : ref(via === "direct" ? expr : deref(expr));
  }

  /** An exclusive reference to the place for the position of an argument, where rustc lends a reference on. */
  borrowMut(place: Place): Expr {
    const { expr, via } = this.resolve(place);
    return via === "exclusive" ? expr : this.exclusive(expr, via);
  }

  /** An exclusive reference that leaves the variable it may come from usable afterwards. */
  reborrowMut(place: Place): Expr {
    const { expr, via } = this.resolve(place);
    return this.exclusive(expr, via);
  }

  private exclusive(expr: Expr, via: Via): Expr {
    if (via === "shared" || via === "text") return this.scope.fail("a write through a shared reference");
    return refMut(via === "direct" ? expr : deref(expr));
  }

  /** The place as the receiver of a method, which takes the references it needs. */
  receiver(place: Place): Expr {
    const { expr, via } = this.resolve(place);
    return via === "box" ? deref(expr) : expr;
  }

  private resolve({ base, proj }: Place): RustPlace {
    const start = this.base(base);
    let { expr, via } = start;
    let id = start.ty;
    for (const step of proj) ({ expr, via, ty: id } = this.step(expr, via, id, step));
    return { expr, via };
  }

  /** The type is null for a capability, which a `unit` projection follows. */
  private base(base: Place["base"]): RustPlace & { readonly ty: TyId | null } {
    const { scope } = this;
    const { cx } = scope;
    switch (base.kind) {
      case "local": {
        const { binding, ty } = scope.info(base.local);
        const isText = cx.types.get(ty).kind === "str" && scope.isSlice(base.local);
        return { expr: path(scope.local(base.local)), via: isText ? "text" : binding === "value" ? "direct" : binding === "ref" ? "shared" : "exclusive", ty };
      }
      case "cap": {
        const { kind } = cx.program.caps.get(base.cap);
        if (kind.kind !== "unit") return scope.fail(`a place inside the capability of the kind "${kind.kind}"`);
        return { expr: path(cx.names.cap(base.cap)), via: scope.capMode(base.cap), ty: null };
      }
      case "static": {
        const def = cx.program.statics.get(base.static);
        // An array is stored as a reference to the data.
        const lent = def.value.kind === "bytes" || isLentStatic(cx, def);
        return { expr: path(cx.names.static(base.static)), via: !lent ? "direct" : cx.types.get(def.ty).kind === "str" ? "text" : "shared", ty: def.ty };
      }
      case "cell":
        return scope.fail("a cell that is not reached through a capability");
      default:
        return unreachable(base, "place base");
    }
  }

  /** `.` and `[…]` follow references and boxes, so what stands before a projection needs no `*`. */
  private step(expr: Expr, via: Via, id: TyId | null, step: Projection): RustPlace & { readonly ty: TyId } {
    const { scope } = this;
    const { types, program, names } = scope.cx;
    const at = (kind: "object" | "tuple" | "newtype") => expectKind(types.get(id ?? scope.fail(`"${step.kind}" of a capability`)), kind);
    switch (step.kind) {
      case "field": {
        const { shape } = expectKind(at("object"), "object");
        const def = program.types.structs.get(shape).fields.find(({ name }) => name === step.name) ?? scope.fail(`no field "${step.name}"`);
        const own = field(expr, names.field(shape, step.name));
        const { kind } = scope.cx.links.storage(types.object(shape), def);
        return { expr: kind === "plain" ? own : field(own, 0), via: kind === "link" ? "box" : "direct", ty: def.ty };
      }
      case "tupleField":
        return { expr: field(expr, step.index), via: "direct", ty: expectKind(at("tuple"), "tuple").elems[step.index] ?? scope.fail(`no element ${step.index}`) };
      case "inner":
        return { expr: field(expr, 0), via: "direct", ty: types.newtype(expectKind(at("newtype"), "newtype").def).base };
      case "index": {
        const elem = id === null ? undefined : types.elementType(id);
        return { expr: index(expr, this.index(step.index)), via: "direct", ty: elem ?? scope.fail("an index into a value without elements") };
      }
      case "unit": {
        const ty = types.get(step.instance.kind === "const" ? step.instance.ty : step.instance.place.ty);
        const { unit } = expectKind(ty, "unitref");
        const def = program.units.get(unit);
        // The storage of a unit with one instance is that instance.
        if (def.storage.kind !== "singleton") return scope.fail(`the unit "${def.name}" has the storage "${def.storage.kind}", which the Rust emitter does not have yet`);
        return { expr, via, ty: types.unitdata(unit) };
      }
      case "cell":
        return { expr: field(expr, names.cell(step.cell)), via: "direct", ty: program.cells.get(step.cell).ty };
      case "variant":
      case "variantField":
      case "some":
        return scope.fail(`the payload of a variant is reached through "${step.kind}" and not through a bound local`);
      default:
        return unreachable(step, "projection");
    }
  }

  /**
   * An index as `usize`. A negative index of at most 32 bits becomes a number outside every
   * array; for 64 bits `as` could drop high bits, and the runtime decides.
   */
  private index(operand: Operand): Expr {
    const { scope } = this;
    if (operand.kind === "const" && operand.value.kind === "int" && operand.value.value >= 0n) return lit.int(operand.value.value);
    const ty = scope.cx.types.get(operand.kind === "const" ? operand.ty : operand.place.ty);
    if (ty.kind === "usize") return this.value(operand);
    if (expectKind(ty, "int").bits === 64) return call(RUNTIME.position, this.value(operand, "free"));
    return cast(this.value(operand, "receiver"), rust.usize);
  }
}
