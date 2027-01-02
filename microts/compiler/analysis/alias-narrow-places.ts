// The places the checker narrows. It identifies a place by what is written: a variable, and
// the properties and constant positions after it. Two different texts are two places here
// also when they name one object; a write through the other text is then a write the checker
// does not see.

import type { HirExpr, HirProgram } from "../hir/nodes.ts";
import { unreachable } from "../support/assert.ts";
import type { DefId, LocalId } from "../support/ids.ts";
import type { Context } from "./alias-context.ts";
import type { IndexExpr, Ref, RefStep } from "./alias-ops.ts";
import type { Root } from "./alias-paths.ts";

/** What selects an element or a property: a constant, or a binding that is never assigned. */
export type Position =
  | { readonly kind: "constant"; readonly value: number }
  | { readonly kind: "local"; readonly local: LocalId }
  | { readonly kind: "global"; readonly def: DefId };

export type SourceStep =
  | { readonly kind: "field"; readonly name: string }
  | { readonly kind: "elem"; readonly at: Position }
  | { readonly kind: "keyed"; readonly at: Position }
  /** An accessor property: its value is what the getter returns. */
  | { readonly kind: "getter"; readonly def: DefId }
  /** What a reactive cell holds (`ref.value`). */
  | { readonly kind: "cell" };

export interface Place {
  readonly id: number;
  /** Null for the type whose static properties follow. */
  readonly root: Root | null;
  /** The place without its last step; null for a root. */
  readonly parent: Place | null;
  readonly step: SourceStep | null;
}

/** One object per place, so that places compare by identity. */
export class Places {
  private readonly roots = new Map<Root | null, Place>();
  private readonly children = new Map<Place, Place[]>();
  private count = 0;

  constructor(private readonly context: Context) {}

  /** Null for an expression whose type the checker does not follow. */
  of(expr: HirExpr): Place | null {
    switch (expr.kind) {
      case "local":
        return this.context.closures.staticLocal(expr.local) === null ? this.local(expr.local) : null;
      case "global":
        return this.root(this.context.paths.roots.global(expr.def));
      case "narrow":
        return expr.how === "map-array" ? null : this.of(expr.value);
      case "coerce":
        return expr.how === "newtype-unwrap" ? this.of(expr.value) : null;
      case "field":
        return this.below(expr.object, { kind: "field", name: expr.name });
      case "tupleField":
        return this.below(expr.object, { kind: "elem", at: { kind: "constant", value: expr.index } });
      case "index": {
        const at = this.position(expr.index);
        return at === null ? null : this.below(expr.object, { kind: "elem", at });
      }
      case "keyedField": {
        const { key } = expr;
        if (key.kind === "enumLit") return this.below(expr.object, { kind: "field", name: String(this.context.types.enumDef(key.def).variants[key.variant]) });
        const at = this.position(key);
        return at === null ? null : this.below(expr.object, { kind: "keyed", at });
      }
      case "vue.refValue":
        return this.below(expr.ref, { kind: "cell" });
      case "vue.reactiveValue":
        return this.below(expr.reactive, { kind: "cell" });
      case "call": {
        const def = getterOf(this.context, expr);
        const [receiver] = expr.args;
        if (def === null) return null;
        return receiver === undefined ? this.extend(this.root(null), { kind: "getter", def }) : this.below(receiver, { kind: "getter", def });
      }
      default:
        // The checker narrows references alone: names and the properties and elements below them.
        return null;
    }
  }

  local(local: LocalId): Place {
    return this.root(this.context.paths.roots.ofLocal(this.context.closures.isPromoted(local) ? "cell" : "local", local));
  }

  extend(parent: Place, step: SourceStep): Place {
    const known = this.children.get(parent) ?? [];
    let child = known.find((place) => place.step !== null && sameStep(place.step, step));
    if (child === undefined) {
      child = { id: this.count++, root: parent.root, parent, step };
      this.children.set(parent, [...known, child]);
    }
    return child;
  }

  /** `place` with the part that is `from` replaced by `to`; null when it is not at or below `from`. */
  rebased(place: Place, from: Place, to: Place): Place | null {
    if (place === from) return to;
    if (place.parent === null || place.step === null) return null;
    const parent = this.rebased(place.parent, from, to);
    return parent === null ? null : this.extend(parent, place.step);
  }

  private root(root: Root | null): Place {
    let place = this.roots.get(root);
    if (place === undefined) this.roots.set(root, (place = { id: this.count++, root, parent: null, step: null }));
    return place;
  }

  private below(object: HirExpr, step: SourceStep): Place | null {
    const parent = this.of(object);
    return parent === null ? null : this.extend(parent, step);
  }

  /** Null for a position that the checker takes for another one each time. */
  private position(expr: HirExpr): Position | null {
    switch (expr.kind) {
      case "literal":
        return expr.value.kind === "int" ? { kind: "constant", value: Number(expr.value.value) } : null;
      case "enumLit": {
        const value = this.context.types.enumDef(expr.def).variants[expr.variant];
        return typeof value === "number" ? { kind: "constant", value } : null;
      }
      case "local":
        return this.context.isAssigned(expr.local) || this.context.closures.isPromoted(expr.local) ? null : { kind: "local", local: expr.local };
      case "global":
        return { kind: "global", def: expr.def };
      case "coerce":
        return expr.how === "int-widen" || expr.how === "enum-to-int" || expr.how === "enum-widen" ? this.position(expr.value) : null;
      default:
        // The checker knows an element by a constant or a name in the brackets, and by nothing else.
        return null;
    }
  }
}

/** The getter a call runs because the source reads a property. */
function getterOf({ program }: Context, expr: Extract<HirExpr, { readonly kind: "call" }>): DefId | null {
  const { callee } = expr;
  const def = callee.kind === "fnRef" ? program.defs.get(callee.def) : null;
  return def?.kind === "fn" && def.getter === true ? def.id : null;
}

function sameStep(a: SourceStep, b: SourceStep): boolean {
  switch (a.kind) {
    case "field":
      return b.kind === "field" && a.name === b.name;
    case "elem":
    case "keyed":
      return b.kind === a.kind && samePosition(a.at, b.at);
    case "getter":
      return b.kind === "getter" && a.def === b.def;
    case "cell":
      return b.kind === "cell";
    default:
      return unreachable(a, "step of a place");
  }
}

function samePosition(a: Position, b: Position): boolean {
  switch (a.kind) {
    case "constant":
      return b.kind === "constant" && a.value === b.value;
    case "local":
      return b.kind === "local" && a.local === b.local;
    case "global":
      return b.kind === "global" && a.def === b.def;
    default:
      return unreachable(a, "position");
  }
}

/** The place and the places it is below, from the root on. */
export function prefixesOf(place: Place): readonly Place[] {
  const out: Place[] = [];
  for (let at: Place | null = place; at !== null; at = at.parent) out.unshift(at);
  return out;
}

/** `place` is `prefix` or a part of it. */
export function isAtOrBelow(place: Place, prefix: Place): boolean {
  for (let at: Place | null = place; at !== null; at = at.parent) if (at === prefix) return true;
  return false;
}

/** The step in the form of the graph; null for a getter and a cell, whose storage the graph does not have. */
export function refStep(step: SourceStep): RefStep | null {
  switch (step.kind) {
    case "field":
      return step;
    case "elem":
      return { kind: "elem", index: indexOf(step.at) };
    case "keyed":
      return { kind: "keyed", key: indexOf(step.at) };
    case "getter":
    case "cell":
      return null;
    default:
      return unreachable(step, "step of a place");
  }
}

function indexOf(at: Position): IndexExpr {
  switch (at.kind) {
    case "constant":
      return { kind: "affine", base: null, offset: at.value };
    case "local":
      return { kind: "affine", base: at.local, offset: 0 };
    case "global":
      return { kind: "unknown" };
    default:
      return unreachable(at, "position");
  }
}

export function refAt(root: Root, steps: readonly RefStep[]): Ref {
  return { root, steps, lifted: false, conversion: "none", exprs: [] };
}

/** The variable when the place is a whole variable. */
export function variableOf({ root, parent }: Place): LocalId | null {
  return parent === null && (root?.kind === "local" || root?.kind === "cell") ? root.local : null;
}

/** The place in the notation of the source. */
export function placeText(program: HirProgram, { root, parent, step }: Place): string {
  if (parent !== null && step !== null) return `${placeText(program, parent)}${stepText(program, parent, step)}`;
  switch (root?.kind) {
    case "local":
    case "cell":
      return program.locals.get(root.local).name;
    case "global":
      return program.defs.get(root.def).name;
    default:
      // The text of a static property begins with the name of its type, which the accessor has. No other root is narrowed.
      return "";
  }
}

function stepText(program: HirProgram, parent: Place, step: SourceStep): string {
  switch (step.kind) {
    case "field":
      return `.${step.name}`;
    case "elem":
    case "keyed":
      return `[${positionText(program, step.at)}]`;
    case "getter": {
      // The name of an accessor is that of its class and of the property.
      const { name } = program.defs.get(step.def);
      return parent.root === null ? name : name.slice(name.lastIndexOf("."));
    }
    case "cell":
      return ".value";
    default:
      return unreachable(step, "step of a place");
  }
}

function positionText(program: HirProgram, at: Position): string {
  switch (at.kind) {
    case "constant":
      return String(at.value);
    case "local":
      return program.locals.get(at.local).name;
    case "global":
      return program.defs.get(at.def).name;
    default:
      return unreachable(at, "position");
  }
}
