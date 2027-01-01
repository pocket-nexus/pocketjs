/**
 * The view vocabulary both dialects share: the parts that are properties of the UI
 * core, not of a framework. Host elements, their attributes, style classes and node
 * references.
 *
 * Nothing about components, props, events between components, slots, two-way binding
 * or control flow is here; each dialect defines those in its own file.
 *
 * Attribute, style property and event names are checked against the generated table
 * `hir/vocab.generated.ts`, which is produced from `contracts/spec`.
 */

import type { Span } from "../support/span.ts";
import type { HirExpr, HirExprBase } from "./nodes.ts";

export type HostElement = "View" | "Text" | "Image" | "ActionHandler" | "AxisHandler" | "MotionHandler";

export const HOST_ELEMENTS: readonly HostElement[] = ["View", "Text", "Image", "ActionHandler", "AxisHandler", "MotionHandler"];

/** The elements that create a node of the UI tree. The others register an input handler and render their children. */
export function isNodeElement(element: HostElement): element is "View" | "Text" | "Image" {
  return element === "View" || element === "Text" || element === "Image";
}

/**
 * One attribute of a host element.
 *
 * `bound` says when the value is evaluated. When false, `value` has the attribute's type
 * and is evaluated once, where the element is created. When true, `value` is a "thunk"
 * lambda returning the attribute's type; the element's unit evaluates it at creation and
 * again when a reactive value it read has changed. The dialect's frontend sets `bound`
 * by the rule of its own compiler: Solid binds a value that contains a call or a
 * property access, Vue binds every `:name` and `v-bind`.
 */
export type HostAttr =
  /** `class`: a value of type `StyleClass`, or an option of one, where an absent value applies no class. */
  | { readonly kind: "class"; readonly value: HirExpr; readonly bound: boolean; readonly span: Span }
  /** `style`: named style properties, applied in order; a later entry overrides an earlier one. */
  | { readonly kind: "style"; readonly entries: readonly HostStyleEntry[]; readonly span: Span }
  /** Any other attribute of the element table: `focusable`, `debugName`, `src`, `button`, `active`, `holdMs`, … */
  | { readonly kind: "prop"; readonly name: string; readonly value: HirExpr; readonly bound: boolean; readonly span: Span }
  /**
   * `onPress`, `@press`, `onHold`, `onDelta`, …: the value is a function, or an option
   * of one, where an absent value registers no handler.
   */
  | { readonly kind: "event"; readonly event: string; readonly handler: HirExpr; readonly bound: boolean; readonly span: Span }
  /**
   * `ref`: names the element's node while it is mounted. `target` is a `noderef` value,
   * or a place of type `option(noderef)` (a local, a `vue.refValue`) that holds the
   * node while the element is mounted and is absent otherwise.
   */
  | { readonly kind: "ref"; readonly target: HirExpr; readonly span: Span };

export type HostStyleEntry =
  /** One key of the style property table. */
  | { readonly kind: "prop"; readonly prop: string; readonly value: HirExpr; readonly bound: boolean; readonly span: Span }
  /**
   * `style={{ ...base, … }}` and `:style="[base, …]"`: an object whose properties are
   * keys of the style property table; an absent optional property sets nothing.
   */
  | { readonly kind: "spread"; readonly value: HirExpr; readonly bound: boolean; readonly span: Span };

export type ViewExpr = ViewClassLitExpr | ViewClassListExpr | ViewCreateNodeRefExpr;

/**
 * A class string literal. The text is compiled to a style record at build time; the
 * value at run time is the record's id. The node's type is `StyleClass`.
 */
export interface ViewClassLitExpr extends HirExprBase {
  readonly kind: "view.classLit";
  readonly text: string;
}

export interface ViewClassPart {
  /** A value of type `StyleClass`. */
  readonly value: HirExpr;
  /** The part applies while this `bool` holds; null for a part that always applies. */
  readonly when: HirExpr | null;
}

/**
 * Several classes applied in order: Solid's `classList`, Vue's array and object forms
 * of `:class`, and a template literal of class names. The node's type is `StyleClass`.
 * A class that is not a literal has one of a set of literal values the frontend can
 * list; a class computed from text at run time is a diagnostic.
 */
export interface ViewClassListExpr extends HirExprBase {
  readonly kind: "view.classList";
  readonly parts: readonly ViewClassPart[];
}

/** `createNodeRef()`: a node reference with no node. The node's type is `noderef`. */
export interface ViewCreateNodeRefExpr extends HirExprBase {
  readonly kind: "view.createNodeRef";
}
