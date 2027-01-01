/**
 * The view vocabulary both dialects share: the parts that are properties of the UI
 * core, not of a framework. Host elements, their attributes, style classes, image
 * sources and node references.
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
 * One attribute of a host element, as written. Whether a value is evaluated once or
 * kept up to date is not recorded: the dialect's lowering decides from the reactive
 * reads the value expression can reach.
 */
export type HostAttr =
  /** `class`: a value of type `StyleClass`. */
  | { readonly kind: "class"; readonly value: HirExpr; readonly span: Span }
  /** `style`: named style properties. */
  | { readonly kind: "style"; readonly entries: readonly HostStyleEntry[]; readonly span: Span }
  /** Any other attribute of the element table: `focusable`, `debugName`, `src`, `button`, `active`, `holdMs`, … */
  | { readonly kind: "prop"; readonly name: string; readonly value: HirExpr; readonly span: Span }
  /** `onPress`, `@press`, `onHold`, `onDelta`, …: `handler` is a function value. */
  | { readonly kind: "event"; readonly event: string; readonly handler: HirExpr; readonly span: Span }
  /** `ref`: a node reference that names the element's node while it is mounted. */
  | { readonly kind: "ref"; readonly target: HirExpr; readonly span: Span };

export interface HostStyleEntry {
  /** A key of the style property table. */
  readonly prop: string;
  readonly value: HirExpr;
  readonly span: Span;
}

export type ViewExpr = ViewClassLitExpr | ViewImageLitExpr | ViewCreateNodeRefExpr;

/**
 * A class string literal. The text is compiled to a style record at build time; the
 * value at run time is the record's id. The node's type is `StyleClass`.
 */
export interface ViewClassLitExpr extends HirExprBase {
  readonly kind: "view.classLit";
  readonly text: string;
}

/** An image source literal: a path resolved against the module's directory at build time. */
export interface ViewImageLitExpr extends HirExprBase {
  readonly kind: "view.imageLit";
  readonly path: string;
}

/** `createNodeRef()`: a node reference with no node. The node's type is `noderef`. */
export interface ViewCreateNodeRefExpr extends HirExprBase {
  readonly kind: "view.createNodeRef";
}
