// The attributes of host elements: their types, and with a vocabulary their names, the
// values an attribute has and the parameters of a handler.

import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { HirExpr } from "./nodes.ts";
import { HOST_ELEMENTS, type HostAttr, type HostElement, type HostStyleEntry } from "./ops-view.ts";
import { readOnly } from "./verify-assign.ts";
import type { VerifyContext } from "./verify-context.ts";
import type { HirVocab } from "./verify-rules.ts";
import { isQuantityIn, isStyleClass } from "./verify-view.ts";
import { isPlaceExpr } from "./visit.ts";
import type { AttributeValueKind, PayloadParam } from "./vocab.ts";

type PropAttr = Extract<HostAttr, { readonly kind: "prop" }>;
type EventAttr = Extract<HostAttr, { readonly kind: "event" }>;

/**
 * The attributes of the node `expr`. `element` is null for the attributes a component
 * passes to the root of its child: that element is not known here, so an attribute has to
 * be one of some element.
 */
export function verifyHostAttrs(cx: VerifyContext, expr: HirExpr, element: HostElement | null, attrs: readonly HostAttr[]): void {
  new HostAttrs(cx, expr, element, attrs).check();
}

class HostAttrs {
  /** The elements the attributes may be for. */
  private readonly candidates: readonly HostElement[];
  private readonly vocab: HirVocab | undefined;

  constructor(
    private readonly cx: VerifyContext,
    private readonly expr: HirExpr,
    private readonly element: HostElement | null,
    private readonly attrs: readonly HostAttr[],
  ) {
    this.candidates = element === null ? HOST_ELEMENTS : [element];
    this.vocab = cx.options.vocab;
  }

  check(): void {
    const names = new Set<string>();
    for (const attr of this.attrs) {
      this.attr(attr);
      // An element takes any number of handlers.
      if (attr.kind === "event") continue;
      const name = attr.kind === "prop" ? attr.name : attr.kind;
      this.requires(!names.has(name), `the attribute ${name} is given once`);
      names.add(name);
    }
    if (this.element === null) return;
    for (const { name, required } of this.vocab?.element(this.element).attributes ?? []) {
      if (required) this.cx.expr(this.expr, "vocab-attribute", names.has(name), `${this.element} has its required attribute ${name}`);
    }
  }

  private requires(ok: boolean, law: string, found?: TyId): void {
    this.cx.expr(this.expr, "host-attr", ok, law, found);
  }

  /** Reports a name that no candidate has. */
  private named(rule: "vocab-attribute" | "vocab-event" | "vocab-style", what: string, name: string, has: (vocab: HirVocab, element: HostElement) => boolean): void {
    const { vocab } = this;
    if (vocab === undefined) return;
    const known = this.candidates.some((candidate) => has(vocab, candidate));
    this.cx.expr(this.expr, rule, known, `${this.element ?? "an element"} has ${what} ${name}`);
  }

  private attribute(name: string): void {
    this.named("vocab-attribute", "an attribute", name, (vocab, on) => vocab.hasAttribute(on, name));
  }

  private attr(attr: HostAttr): void {
    const { cx } = this;
    const { q } = cx;
    switch (attr.kind) {
      case "class": {
        this.attribute("class");
        const ty = cx.valueOf(attr.value, attr.bound, "the class");
        if (ty !== null) this.requires(isStyleClass(cx, q.withoutOption(ty)), "a class is a StyleClass or an option of one", ty);
        return;
      }
      case "style":
        this.attribute("style");
        for (const entry of attr.entries) this.styleEntry(entry);
        return;
      case "prop":
        return this.prop(attr);
      case "event":
        return this.event(attr);
      case "ref": {
        const { noderef } = cx.types;
        const { target } = attr;
        if (target.ty === noderef) return;
        const holds = q.optionInner(target.ty) === noderef && isPlaceExpr(target);
        this.requires(holds, "the target of ref is a node reference, or a place that holds one or nothing", target.ty);
        const law = holds ? readOnly(cx, target, "value") : null;
        if (law !== null) this.requires(false, `the target of ref is written: ${law}`);
        return;
      }
      default:
        return unreachable(attr, "host attribute");
    }
  }

  private prop(attr: PropAttr): void {
    const { cx, vocab } = this;
    const { name } = attr;
    this.requires(name !== "class" && name !== "style", `the attribute ${name} has a form of its own`);
    this.attribute(name);
    const ty = cx.valueOf(attr.value, attr.bound, `the attribute ${name}`);
    if (ty === null) return;
    const value = cx.q.withoutOption(ty);
    const kinds = vocab === undefined ? [] : this.candidates.flatMap((candidate) => vocab.attribute(candidate, name)?.value ?? []);
    if (kinds.length === 0) return this.requires(cx.q.isScalar(value) || value === cx.types.bool, `the attribute ${name} is a scalar or a string`, ty);
    const fits = kinds.some((kind) => this.isValueOf(kind, attr.value, value));
    this.requires(fits, `the attribute ${name} is ${[...new Set(kinds)].map((kind) => `a value of the kind "${kind}"`).join(" or ")}`, ty);
  }

  /** `ty` is the type of a present value, and `value` the expression written for the attribute. */
  private isValueOf(kind: AttributeValueKind, value: HirExpr, ty: TyId): boolean {
    const { cx, vocab } = this;
    const { q } = cx;
    switch (kind) {
      case "style-class":
      case "style":
        // These two are attributes of other kinds.
        return true;
      case "bool":
        return ty === cx.types.bool;
      case "string":
        return q.is(q.underlying(ty), "str");
      case "image":
        return q.is(ty, "str") || this.isNameOf(value, ty, () => true);
      case "milliseconds":
        return isQuantityIn(cx, ty, "Ms");
      case "button":
        return q.isInteger(ty) || q.enumDef(ty)?.variants.every((variant) => typeof variant === "number") === true;
      case "relative-axis":
        return this.isNameOf(value, ty, (name) => vocab?.relativeAxis(name) !== undefined);
      case "motion-value":
        return this.isNameOf(value, ty, (name) => vocab?.motionValue(name) !== undefined);
      case "motion-quality":
        return this.isNameOf(value, ty, (name) => vocab?.motionQuality(name) !== undefined);
      default:
        return unreachable(kind, "attribute value");
    }
  }

  private isNameOf(value: HirExpr, ty: TyId, known: (name: string) => boolean): boolean {
    return this.namesOf(value, ty)?.every(known) === true;
  }

  /** The strings a value of the type `ty` can be: a literal is one, an enum is a set. Null for any other type. */
  private namesOf(value: HirExpr, ty: TyId): readonly string[] | null {
    if (value.kind === "literal") return value.value.kind === "str" ? [value.value.value] : null;
    const variants = this.cx.q.enumDef(ty)?.variants;
    const named = value.kind === "enumLit" ? variants?.slice(value.variant, value.variant + 1) : variants;
    const names = named?.filter((name) => typeof name === "string");
    return names === undefined || names.length !== named?.length ? null : names;
  }

  // Handlers

  private event(attr: EventAttr): void {
    const { cx, vocab } = this;
    const { event } = attr;
    this.named("vocab-event", "an event", event, (known, on) => known.hasEvent(on, event));
    const ty = cx.valueOf(attr.handler, attr.bound, `the handler of ${event}`);
    if (ty === null) return;
    const fn = cx.q.as(cx.q.withoutOption(ty), "fn");
    if (fn === null) return this.requires(false, `the handler of ${event} is a function or an option of one`, ty);
    this.requires(!fn.async && fn.ret === cx.types.unit, `the handler of ${event} is not async and has no result`, ty);
    const payloads = vocab === undefined ? [] : this.candidates.flatMap((candidate) => this.payloadsOf(vocab, candidate, event));
    if (payloads.length === 0) return;
    const takes = (payload: readonly PayloadParam[]): boolean => payload.length === fn.params.length && payload.every(({ type }, i) => cx.types[type] === fn.params[i]);
    const law = [...new Set(payloads.map((payload) => `(${payload.map(({ name, type }) => `${name}: ${type}`).join(", ")})`))].join(" or ");
    this.requires(payloads.some(takes), `the handler of ${event} takes ${law}`, ty);
  }

  /** The parameter lists the event can have. Those of a `MotionHandler` follow from its motion value. */
  private payloadsOf(vocab: HirVocab, element: HostElement, event: string): (readonly PayloadParam[])[] {
    const info = vocab.event(element, event);
    if (info === undefined) return [];
    if (info.payload !== null) return [info.payload];
    const value = this.attrs.find((attr) => attr.kind === "prop" && attr.name === "value");
    if (value?.kind !== "prop") return [];
    return (this.namesOf(value.value, value.value.ty) ?? []).flatMap((name) => {
      const motion = vocab.motionValue(name);
      return motion === undefined ? [] : [motion.payload];
    });
  }

  // Style

  private styleEntry(entry: HostStyleEntry): void {
    const { cx } = this;
    switch (entry.kind) {
      case "prop": {
        const ty = cx.valueOf(entry.value, entry.bound, `the style property ${entry.prop}`);
        if (ty !== null) this.styleValue(entry.prop, ty);
        return;
      }
      case "spread": {
        const ty = cx.valueOf(entry.value, entry.bound, "a spread of style properties");
        if (ty === null) return;
        const fields = cx.fieldsOf(ty);
        if (fields === null) return this.requires(false, "a spread of style properties is an object", ty);
        for (const field of fields) this.styleValue(field.name, field.ty);
        return;
      }
      default:
        return unreachable(entry, "style entry");
    }
  }

  private styleValue(name: string, ty: TyId): void {
    const { cx, vocab } = this;
    this.named("vocab-style", "a style property", name, (known, on) => known.admitsStyleProp(on, name));
    const value = cx.q.withoutOption(ty);
    const info = vocab?.styleProp(name);
    if (info === undefined) return this.requires(cx.q.isScalar(value), `the style property ${name} is a number or a name`, ty);
    const isName = info.type !== "f32" && !cx.q.is(value, "newtype") && cx.q.isScalar(value);
    this.requires(isName || isQuantityIn(cx, value, info.unit), `the style property ${name} is a number${info.unit === null ? "" : ` or a ${info.unit}`}${info.type === "f32" ? "" : " or a name"}`, ty);
  }
}
