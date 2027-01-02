// The patterns of `match` and `unwrap`, and the expression that is tested. Rust lends the
// parts of a value through a reference to it; where the arms mix owned and lent parts, the
// place itself is tested and each part says how it is bound.

import { unreachable } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import type { Binding, MatchBind, MatchPattern, Place } from "../../mir/nodes.ts";
import type { Expr, Pattern, Stmt } from "./ast.ts";
import { block, deref, field, fieldPat, letElse, letStmt, pat, path, ref, refMut } from "./build.ts";
import { constPattern } from "./emit-const.ts";
import type { Operands } from "./emit-place.ts";
import type { FnScope } from "./emit-scope.ts";
import { boundType, sumField, variantPath } from "./emit-types.ts";
import { isHeld, takesPart } from "./held.ts";
import type { FieldStorage } from "./link-groups.ts";
import { trapCall } from "./runtime-abi.ts";
import { method } from "./rust-methods.ts";
import { textPattern } from "./text-forms.ts";

/**
 * How the parts of the tested value reach the locals. "emptied": a part is taken out of a
 * link or a nest. The patterns test the place, and the arm takes the value from it.
 */
type Mode = "none" | "ref" | "mut" | "place" | "emptied";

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
    const { cx, fn } = scope;
    if (takesPart(cx, fn, binds) && isHeld(cx, fn, tested)) this.mode = "emptied";
    else this.mode = only === undefined ? "none" : bindings.size > 1 || only === "value" ? "place" : only;
  }

  /** What stands after `match` or `=`. */
  scrutinee(): Expr {
    const { operands, tested, mode } = this;
    if (this.scope.cx.types.get(tested.ty).kind === "str") return operands.borrow(tested);
    if ((mode === "ref" || mode === "mut") && this.scope.cx.boxedOption(tested.ty)) {
      // The `Some` of the result has a reference to what is in the box.
      if (mode === "mut") operands.reborrowMut(tested);
      return method(operands.receiver(tested), mode === "ref" ? "as_deref" : "as_deref_mut");
    }
    switch (mode) {
      case "none":
      case "place":
      case "emptied":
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
  pattern(pattern: MatchPattern, binds: readonly MatchBind[], mode = this.mode): Pattern {
    const { scope, tested } = this;
    const { cx } = scope;
    switch (pattern.kind) {
      case "default":
        return pat.wildcard;
      case "none":
        return pat.path("None");
      case "some":
        return pat.tupleStruct("Some", this.part(binds.find((bind) => bind.field === null), mode));
      case "const": {
        const texts = pattern.values.flatMap((value) => (value.kind === "str" ? [value.value] : []));
        if (texts.length > 0) return textPattern(texts, scope.tested());
        const values = pattern.values.map((value) => pat.constant(constPattern(cx, value, tested.ty)));
        const [only] = values;
        return values.length === 1 && only !== undefined ? only : pat.or(values);
      }
      case "variant": {
        const target = variantPath(cx, tested.ty, pattern.name);
        const ty = cx.types.get(tested.ty);
        if (ty.kind !== "sum") return pat.tupleStruct(target, this.part(binds.find((bind) => bind.field === null), mode));
        const { fields } = this.sumVariant(pattern.name);
        if (fields.length === 0) return pat.path(target);
        const parts = binds.map((bind) => fieldPat(sumField(cx, tested.ty, pattern.name, bind.field ?? scope.fail("a bind without the field of the variant")), this.part(bind, mode)));
        return pat.struct(target, parts, parts.length < fields.length);
      }
      default:
        return unreachable(pattern, "pattern");
    }
  }

  /** What an arm starts with: the value that is taken from an emptied place, and the parts that are in a link or a nest as the locals the body expects. */
  opened(pattern: MatchPattern, binds: readonly MatchBind[]): readonly Stmt[] {
    const { scope } = this;
    const taken = this.mode === "emptied" && binds.length > 0
      ? [letElse(this.pattern(pattern, binds, "place"), this.operands.emptied(this.tested), block([], trapCall("unreachable", null)))]
      : [];
    return [...taken, ...this.unwrapped(pattern, binds)];
  }

  private unwrapped(pattern: MatchPattern, binds: readonly MatchBind[]): readonly Stmt[] {
    const { scope } = this;
    return binds.flatMap(({ field: part, local }) => {
      const storage = this.storage(pattern, part);
      if (storage === "plain") return [];
      const { ty, binding } = scope.info(local);
      const name = scope.local(local);
      const content = storage === "link" ? deref(field(path(name), 0)) : field(path(name), 0);
      const value = binding === "value" ? method(path(name), "into_inner") : binding === "ref" ? ref(content) : refMut(content);
      return [letStmt(scope.mutable(local) ? pat.bindMut(name) : name, value, boundType(scope.cx, ty, binding))];
    });
  }

  private part(bind: MatchBind | undefined, mode: Mode): Pattern {
    if (bind === undefined || mode === "emptied") return pat.wildcard;
    const { scope } = this;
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

  /** How the tested value stores a part. `name` is the field of a variant of a sum. */
  private storage(pattern: MatchPattern, name: string | null): FieldStorage["kind"] {
    const { cx } = this.scope;
    const { ty } = this.tested;
    if (pattern.kind === "some") return (this.mode === "place" || this.mode === "emptied") && cx.boxedOption(ty) ? "link" : "plain";
    if (pattern.kind !== "variant" || name === null) return "plain";
    const part = this.sumVariant(pattern.name).fields.find((each) => each.name === name);
    return part === undefined ? "plain" : cx.links.storage(ty, part).kind;
  }

  private sumVariant(name: string) {
    const { cx } = this.scope;
    const ty = cx.types.get(this.tested.ty);
    const variant = ty.kind === "sum" ? cx.program.types.sums.get(ty.def).variants.find((other) => other.name === name) : undefined;
    return variant ?? this.scope.fail(`no variant "${name}"`);
  }
}
