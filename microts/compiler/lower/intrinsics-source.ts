// What a callback does with the array its intrinsic runs over.
//
// A loop statement of MIR runs over an array its body does not write, and the body of a sort
// does not touch the array at all. JavaScript has neither rule, so the lowering asks here
// before it chooses a form. The answer comes from the code the callback can run: its own
// body and every function that can be called from there. A place in that code is compared
// with the array after each name has been followed to the storage it stands for:
//
// - a variable of the function under construction is what its binding says;
// - a name for a part of another place (`const row = rows[i]`, the element of an inner
//   loop) is followed through its initialiser;
// - a variable of the code itself is storage of its own, and so is a parameter: a write
//   through it counts at the call, whose argument is the place;
// - a place that cannot be followed counts as the array.
//
// The element a callback gets is its own way to the array: what it does through that name is
// not counted.

import type { Callee, ClassMember } from "../analysis/closure-facts.ts";
import { INTRINSICS, type IntrinsicInfo } from "../hir/intrinsics.ts";
import { type HirCallExpr, type HirExpr, type HirFnDef, type HirIntrinsicExpr, type HirStmt, isCoreExpr } from "../hir/nodes.ts";
import { changesAbsence, type HirVisitor, walkFn } from "../hir/visit.ts";
import { op, proj } from "../mir/construct.ts";
import type { Place, Projection } from "../mir/nodes.ts";
import { placesOverlap } from "../mir/place.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { ClosureId, DefId, LocalId } from "../support/ids.ts";
import { anyElement, resolved } from "./intrinsics-args.ts";
import { plainPlace, type VarBinding } from "./binding.ts";
import type { FnCx } from "./context.ts";
import { variantOfMember } from "./place.ts";

export interface SourceUse {
  /** The callback can change the array, or an element other than through the one it gets. */
  readonly writes: boolean;
  /** The callback can remove, move or replace an element: what was visited is then no longer at its position. */
  readonly replaces: boolean;
  /** The callback can read or change the array other than through the element it gets. */
  readonly touches: boolean;
}

/** The positions of the element and of the array among the arguments of a callback. */
export interface CallbackShape {
  readonly elements: readonly number[];
  readonly array: number | null;
}

export function callbackShape({ op: name }: HirIntrinsicExpr): CallbackShape {
  switch (name) {
    case "arr.reduce":
    case "arr.reduceRight":
      return { elements: [1], array: 3 };
    case "arr.sort":
    case "arr.toSorted":
      return { elements: [0, 1], array: null };
    case "arr.generate":
      return { elements: [], array: null };
    default:
      // `(item, index, array)`, as every other callback of an array has it.
      return { elements: [0], array: 2 };
  }
}

/** What the callback at position 1 of an intrinsic does with the array at `source`, which is the location of argument 0. */
export function sourceUse(cx: FnCx, expr: HirIntrinsicExpr, source: Place): SourceUse {
  return new ReachedCode(cx, expr, resolved(cx, source)).sourceUse();
}

/** Where a name of the reached code points. */
type Naming =
  /** A name for the place of `expr`, or of its elements. */
  | { readonly kind: "alias"; readonly of: HirExpr; readonly element: boolean }
  /** The element the callback gets. */
  | { readonly kind: "item" }
  /** The array the callback gets. */
  | { readonly kind: "source" };

/** What a place expression means: storage, storage that is not the array, or not known. */
type Meaning = { readonly kind: "place"; readonly place: Place } | { readonly kind: "other" } | { readonly kind: "unknown" };

/** The step of a part that is not known: `placesOverlap` gives no meaning to what follows it. */
const ANY_PART: Projection = proj.inner;

function partOf(place: Place): Place {
  return { ...place, proj: [...place.proj, ANY_PART] };
}

const OTHER: Meaning = { kind: "other" };
const UNKNOWN: Meaning = { kind: "unknown" };

class ReachedCode {
  private readonly visited = new Set<DefId>();
  private readonly names = new Map<LocalId, Naming>();
  private readonly written: HirExpr[] = [];
  /** Places that are written and keep the elements they have at their positions. */
  private readonly appended: HirExpr[] = [];
  private readonly read: HirExpr[] = [];
  /** Place expressions that are the base of another one. */
  private readonly inner = new Set<HirExpr>();
  /** What a called function does with the array it gets as an argument. */
  private passed: "written" | "read" | null = null;
  /** The code has an operation this file does not know, which can run functions. */
  private opaque = false;

  constructor(
    private readonly cx: FnCx,
    private readonly expr: HirIntrinsicExpr,
    private readonly array: Place,
  ) {
    const callee = cx.shared.closures.callback(expr.id, 1);
    if (callee.kind === "inline") this.enterInline(callee.def);
    else this.enterCalled(callee);
  }

  private enterInline(id: DefId): void {
    const { elements, array } = callbackShape(this.expr);
    for (const [i, { local }] of fnOf(this.cx, id).params.entries()) {
      if (elements.includes(i)) this.names.set(local, { kind: "item" });
      else if (array === i) this.names.set(local, { kind: "source" });
    }
    this.reach(id);
  }

  private enterCalled(callee: Callee): void {
    const { closures, types } = this.cx.shared;
    const { array } = callbackShape(this.expr);
    const ty = types.get(this.callback().ty);
    const targets = closures.targets(callee);
    // The callback gets the array as an argument.
    if (array !== null && ty.kind === "fn" && ty.params.length > array) {
      this.passed = targets.some((def) => this.writesParam(def, array)) ? "written" : "read";
    }
    if (callee.kind !== "direct" && this.writesSelf(callee.class)) this.written.push(this.callback());
    for (const def of targets) this.reach(def);
  }

  sourceUse(): SourceUse {
    const met = (exprs: readonly HirExpr[]): readonly Meaning[] =>
      exprs.map((expr) => this.meaning(expr)).filter((meaning) => meaning.kind === "unknown" || (meaning.kind === "place" && placesOverlap(meaning.place, this.array)));
    const written = met(this.written);
    const isShared = (exprs: readonly HirExpr[]): boolean => exprs.some((expr) => this.isShared(this.meaning(expr)));
    // A write below an element changes the object that is there.
    const isBelowElement = (meaning: Meaning) => meaning.kind === "place" && meaning.place.proj.length > this.array.proj.length + 1;
    const replaces = this.opaque || this.passed === "written" || !written.every(isBelowElement);
    const writes = replaces || written.length > 0 || met(this.appended).length > 0 || isShared(this.written) || isShared(this.appended);
    return { writes, replaces, touches: writes || this.passed === "read" || met(this.read).length > 0 || isShared(this.read) };
  }

  /** Another name of the function can lead into the array: what it writes there is no slot the loop reads, and no element. */
  private isShared(meaning: Meaning): boolean {
    return meaning.kind === "place" && this.cx.sharesArray(meaning.place.base, this.array.base);
  }

  private callback(): HirExpr {
    return this.expr.args[1] ?? bug(`the intrinsic "${this.expr.op}" has no callback`);
  }

  // ----------------------------------------------------------------------------------
  // Collecting
  // ----------------------------------------------------------------------------------

  private reach(id: DefId): void {
    if (this.visited.has(id)) return;
    this.visited.add(id);
    const def = this.cx.shared.program.defs.get(id);
    // A function without a body belongs to the host, which holds no array of the program.
    if (def.kind === "fn") walkFn(def, this.visitor);
  }

  private readonly visitor: HirVisitor = {
    enterStmt: (stmt) => this.statement(stmt),
    enterExpr: (expr) => this.expression(expr),
  };

  private statement(stmt: HirStmt): void {
    if (stmt.kind === "let" && stmt.init !== null) this.name(stmt.local, stmt.init, false);
    if (stmt.kind === "forOf") {
      this.name(stmt.binder, stmt.iterable, true);
      this.loopOver(stmt.binder, stmt.iterable);
    }
  }

  /** A loop that writes the elements through its variable holds the whole elements. None of them leaves its position. */
  private loopOver(element: LocalId, array: HirExpr): void {
    const naming = this.cx.shared.alias.local(element);
    if (naming.kind === "alias" && naming.written) this.appended.push(array);
  }

  /** A local that the alias analysis made a name for a place. Any other local has storage of its own. */
  private name(local: LocalId, of: HirExpr, element: boolean): void {
    if (this.cx.shared.alias.local(local).kind === "alias") this.names.set(local, { kind: "alias", of, element });
  }

  private expression(expr: HirExpr): void {
    switch (expr.kind) {
      case "local":
      case "global":
        return this.useOf(expr, null);
      case "field":
      case "tupleField":
      case "keyedField":
      case "index":
        return this.useOf(expr, expr.object);
      case "narrow":
        return this.useOf(expr, expr.value);
      case "assign":
        this.written.push(expr.place);
        // The index after the last one appends.
        if (expr.op === "set" && expr.place.kind === "index") this.appended.push(expr.place.object);
        return;
      case "optChain":
        return this.name(expr.binder, expr.base, false);
      case "call":
        return this.call(expr);
      case "intrinsic":
        return this.intrinsic(expr);
      case "view.classLit":
      case "vue.refValue":
      case "vue.reactiveValue":
      case "vue.hasSlot":
      case "solid.text":
        return;
      default:
        // The parts of another core expression are visited on their own. What an operation of a dialect runs is not known.
        if (!isCoreExpr(expr)) this.opaque = true;
    }
  }

  /** A use of a place. The base of a longer place is not used on its own. */
  private useOf(expr: HirExpr, base: HirExpr | null): void {
    if (base !== null) this.inner.add(base);
    if (!this.inner.has(expr)) this.read.push(expr);
    if (this.cx.shared.alias.read(expr.id) !== "read") this.written.push(expr);
  }

  private call(expr: HirCallExpr): void {
    const { closures, alias } = this.cx.shared;
    const callee = closures.callee(expr.id);
    expr.args.forEach((arg, i) => {
      if (alias.argMode(expr.id, i) === "mut") this.written.push(arg);
    });
    if (callee.kind !== "direct" && this.writesSelf(callee.class)) this.written.push(expr.callee);
    for (const def of closures.targets(callee)) this.reach(def);
  }

  private intrinsic(expr: HirIntrinsicExpr): void {
    const { closures } = this.cx.shared;
    const info: IntrinsicInfo = INTRINSICS[expr.op];
    const writes = expr.op === "arr.push" ? this.appended : this.written;
    for (const at of info.mutates) writes.push(expr.args[at] ?? bug(`the intrinsic "${expr.op}" has no place`));
    const [array] = expr.args;
    const shape = callbackShape(expr);
    for (const at of info.callbacks) {
      const callback = expr.args[at];
      if (callback === undefined || array === undefined) continue;
      const callee = closures.callback(expr.id, at);
      const targets = closures.targets(callee);
      if (callee.kind === "inline") {
        const { params } = fnOf(this.cx, callee.def);
        // The callback itself runs again below this point: its element is then one of another
        // run over an array that can be the same.
        params.forEach(({ local }, i) => {
          if (shape.elements.includes(i)) {
            this.names.set(local, { kind: "alias", of: array, element: true });
            this.loopOver(local, array);
          }
          if (shape.array === i) this.names.set(local, { kind: "alias", of: array, element: false });
        });
      } else {
        const given = [...shape.elements, ...(shape.array === null ? [] : [shape.array])];
        if (given.some((i) => targets.some((def) => this.writesParam(def, i)))) this.written.push(array);
        if (callee.kind !== "direct" && this.writesSelf(callee.class)) this.written.push(callback);
      }
      for (const def of targets) this.reach(def);
    }
  }

  private writesParam(id: DefId, index: number): boolean {
    const { program, alias } = this.cx.shared;
    const def = program.defs.get(id);
    return def.kind === "fn" && index < def.params.length && alias.paramMode(id, index) === "mut";
  }

  /** A call of a value of the class writes variables that live in the value. */
  private writesSelf(id: ClosureId): boolean {
    const { closures, alias } = this.cx.shared;
    const { ownState, members } = closures.classes.get(id);
    return ownState || members.some(({ kind, def }: ClassMember) => kind === "lambda" && alias.writesEnvironment(def));
  }

  // ----------------------------------------------------------------------------------
  // Following names
  // ----------------------------------------------------------------------------------

  private meaning(expr: HirExpr): Meaning {
    switch (expr.kind) {
      case "local":
        return this.ofLocal(expr.local);
      case "global": {
        const { alias, closures, program } = this.cx.shared;
        const place = alias.modulePlace(expr.def);
        if (place !== null) return this.meaning(place);
        // A function without a run-time value has no storage, and a variable of the host is not an array of the program.
        const isStored = program.defs.get(expr.def).kind === "global" && closures.staticGlobal(expr.def) === null;
        return isStored ? this.ofGlobal(expr.def) : OTHER;
      }
      case "field":
        return this.below(expr.object, proj.field(expr.name));
      case "tupleField":
        return this.below(expr.object, this.cx.shared.types.get(expr.object.ty).kind === "tuple" ? proj.tupleField(expr.index) : proj.index(this.cx.f.i32(expr.index)));
      case "index":
        return this.below(expr.object, this.element(expr.index));
      case "keyedField":
        return this.below(expr.object, ANY_PART);
      case "narrow":
        if (expr.how === "variant") return this.below(expr.value, proj.variant(variantOfMember(this.cx, this.cx.ty(expr.value), this.cx.ty(expr))));
        return expr.how === "some" ? this.below(expr.value, proj.some) : this.meaning(expr.value);
      case "coerce":
        return expr.how === "newtype-unwrap" && this.cx.shared.types.get(this.cx.ty(expr.value)).kind === "newtype" ? this.below(expr.value, proj.inner) : this.meaning(expr.value);
      case "seq":
        return this.meaning(expr.value);
      case "assign":
        return this.meaning(expr.place);
      case "optChain":
        return this.meaning(expr.body);
      case "call":
        return this.ofCall(expr);
      case "intrinsic": {
        const [shared] = INTRINSICS[expr.op].resultAliases;
        if (shared === undefined || shared.via === "elements") return OTHER;
        return this.below(expr.args[shared.arg] ?? bug("an alias of an argument that is missing"), this.element(null));
      }
      case "logical":
        return changesAbsence(this.cx.shared.types, expr) ? this.meaning(expr.left) : UNKNOWN;
      case "cond":
      case "await":
      case "error":
        return UNKNOWN;
      case "literal":
      case "enumLit":
      case "fnRef":
      case "lambda":
      case "unary":
      case "binary":
      case "object":
      case "array":
      case "tuple":
      case "template":
        return OTHER;
      default:
        return isCoreExpr(expr) ? unreachable(expr, "expression") : UNKNOWN;
    }
  }

  private ofLocal(local: LocalId): Meaning {
    const naming = this.names.get(local);
    if (naming !== undefined) {
      if (naming.kind === "item") return OTHER;
      if (naming.kind === "source") return { kind: "place", place: this.array };
      return naming.element ? this.below(naming.of, this.element(null)) : this.meaning(naming.of);
    }
    const binding = this.cx.tryLookup(local);
    return binding === null ? OTHER : this.ofBinding(binding);
  }

  private ofBinding(binding: VarBinding): Meaning {
    switch (binding.kind) {
      case "operand":
        return binding.operand.kind === "const" ? OTHER : this.ofPlace(binding.operand.place);
      case "target": {
        const place = plainPlace(binding);
        return this.ofPlace(place ?? partOf(binding.base));
      }
      case "optional":
        return this.ofBinding(binding.payload);
      case "static":
        return OTHER;
      default:
        return unreachable(binding, "variable");
    }
  }

  private ofPlace(place: Place): Meaning {
    return { kind: "place", place: resolved(this.cx, place) };
  }

  private ofCall(expr: HirCallExpr): Meaning {
    const result = this.cx.shared.alias.callResult(expr.id);
    if (result.kind === "value") return OTHER;
    const { root, steps } = result;
    const at = root.kind === "global" ? this.ofGlobal(root.def) : this.meaning(expr.args[root.index] ?? bug("a place function returns a part of an argument that is missing"));
    return at.kind === "place" && steps.length > 0 ? { kind: "place", place: partOf(at.place) } : at;
  }

  private ofGlobal(def: DefId): Meaning {
    return this.ofPlace(this.cx.shared.state.global(this.cx.f, def));
  }

  private below(object: HirExpr, step: Projection): Meaning {
    const at = this.meaning(object);
    return at.kind === "place" ? { kind: "place", place: { ...at.place, proj: [...at.place.proj, step] } } : at;
  }

  /** An element; the position is a constant when the source has one. */
  private element(index: HirExpr | null): Projection {
    const { i32 } = this.cx.shared.types;
    if (index?.kind === "literal" && index.value.kind === "int") return proj.index(op.int(index.value.value, i32));
    return anyElement(this.array);
  }
}

function fnOf({ shared }: FnCx, id: DefId): HirFnDef {
  const def = shared.program.defs.get(id);
  return def.kind === "fn" ? def : bug("a callback is not a function");
}
