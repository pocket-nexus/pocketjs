// The patterns of `match` and `unwrap`, and the expression that is tested. Rust lends the
// parts of a value through a reference to it; where the arms mix owned and lent parts, the
// place itself is tested and each part says how it is bound.

import { unreachable } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import type { Binding, MatchBind, MatchPattern, Place } from "../../mir/nodes.ts";
import type { Expr, Pattern, Stmt } from "./ast.ts";
import { deref, fieldPat, letStmt, method, pat, path } from "./build.ts";
import { constPattern } from "./emit-const.ts";
import type { Operands } from "./emit-place.ts";
import type { FnScope } from "./emit-scope.ts";
import { boundType, sumField, variantPath } from "./emit-types.ts";

/** How the parts of the tested value reach the locals. */
type Mode = "none" | "ref" | "mut" | "place";

export class Patterns {
  private readonly mode: Mode;

  /** `binds` are those of every arm. */
  constructor(
    private readonly scope: FnScope,
    private readonly operands: Operands,
    private readonly tested: Place,
    binds: readonly MatchBind[],
  ) {
    const bindings = new Set<Binding>(binds.map(({ local }) => scope.info(local).binding));
    const [only] = bindings;
    this.mode = only === undefined ? "none" : bindings.size > 1 || only === "value" ? "place" : only;
  }

  /** What stands after `match` or `=`. */
  scrutinee(): Expr {
    const { operands, tested, mode } = this;
    if (this.scope.cx.types.get(tested.ty).kind === "str") {
      // A `String` has no patterns; the slice of its text has.
      const { base, proj } = tested;
      const isSlice = proj.length === 0 && (base.kind === "static" || (base.kind === "local" && this.scope.isSlice(base.local)));
      return isSlice ? operands.borrow(tested) : method(operands.receiver(tested), "as_str");
    }
    if ((mode === "ref" || mode === "mut") && this.scope.cx.boxedOption(tested.ty)) {
      // The `Some` of the result has a reference to what is in the box.
      if (mode === "mut") operands.reborrowMut(tested);
      return method(operands.receiver(tested), mode === "ref" ? "as_deref" : "as_deref_mut");
    }
    switch (mode) {
      case "none":
      case "place":
        return operands.place(tested);
      case "ref":
        return operands.borrow(tested);
      case "mut":
        return operands.reborrowMut(tested);
      default:
        return unreachable(mode, "match mode");
    }
  }

  /** `default` is the wildcard. */
  pattern(pattern: MatchPattern, binds: readonly MatchBind[]): Pattern {
    const { scope, tested } = this;
    const { cx } = scope;
    switch (pattern.kind) {
      case "default":
        return pat.wildcard;
      case "none":
        return pat.path("None");
      case "some":
        return pat.tupleStruct("Some", this.part(binds.find(({ field }) => field === null)));
      case "const": {
        const values = pattern.values.map((value) => pat.constant(constPattern(cx, value, tested.ty)));
        const [only] = values;
        return values.length === 1 && only !== undefined ? only : pat.or(...values);
      }
      case "variant": {
        const target = variantPath(cx, tested.ty, pattern.name);
        const ty = cx.types.get(tested.ty);
        if (ty.kind !== "sum") return pat.tupleStruct(target, this.part(binds.find(({ field }) => field === null)));
        const { fields } = this.sumVariant(pattern.name);
        if (fields.length === 0) return pat.path(target);
        const parts = binds.map((bind) => fieldPat(sumField(cx, tested.ty, pattern.name, bind.field ?? scope.fail("a bind without the field of the variant")), this.part(bind)));
        return pat.struct(target, parts, parts.length < fields.length);
      }
      default:
        return unreachable(pattern, "pattern");
    }
  }

  /** The parts that are behind a box, as the locals the body expects. */
  unboxed(pattern: MatchPattern, binds: readonly MatchBind[]): readonly Stmt[] {
    const { scope } = this;
    return binds.flatMap(({ field, local }) => {
      if (!this.isBoxed(pattern, field)) return [];
      const { ty, binding } = scope.info(local);
      const name = scope.local(local);
      const value = binding === "value" ? deref(path(name)) : path(name);
      return [letStmt(scope.mutable(local) ? pat.bindMut(name) : name, value, boundType(scope.cx, ty, binding))];
    });
  }

  private part(bind: MatchBind | undefined): Pattern {
    if (bind === undefined) return pat.wildcard;
    const { scope, mode } = this;
    const { binding, ty } = scope.info(bind.local);
    const name = scope.local(bind.local);
    if (mode !== "place") return pat.bind(name);
    switch (binding) {
      case "value":
        this.checkTaken(ty);
        return scope.mutable(bind.local) ? pat.bindMut(name) : pat.bind(name);
      case "ref":
        return pat.bindRef(name);
      case "mut":
        // The place has to be one that can be written.
        this.operands.reborrowMut(this.tested);
        return pat.bindRefMut(name);
      default:
        return unreachable(binding, "binding");
    }
  }

  /** A part that is no bitwise copy moves out of the tested place, which the function then has to own. */
  private checkTaken(ty: TyId): void {
    const { base, proj } = this.tested;
    if (this.scope.cx.copy(ty)) return;
    const owned = base.kind === "local" && this.scope.info(base.local).binding === "value" && !proj.some((step) => step.kind === "index");
    if (!owned) this.scope.fail("a part is moved out of a place the function does not own: it needs a take or a clone");
  }

  private isBoxed(pattern: MatchPattern, field: string | null): boolean {
    const { cx } = this.scope;
    if (pattern.kind === "some") return this.mode === "place" && cx.boxedOption(this.tested.ty);
    if (pattern.kind !== "variant" || field === null) return false;
    const part = this.sumVariant(pattern.name).fields.find(({ name }) => name === field);
    return part !== undefined && cx.boxedField(part);
  }

  private sumVariant(name: string) {
    const { cx } = this.scope;
    const ty = cx.types.get(this.tested.ty);
    const variant = ty.kind === "sum" ? cx.program.types.sums.get(ty.def).variants.find((other) => other.name === name) : undefined;
    return variant ?? this.scope.fail(`no variant "${name}"`);
  }
}
