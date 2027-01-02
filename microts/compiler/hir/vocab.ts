/**
 * Lookups over the generated host vocabulary (`vocab.generated.ts`). Frontends and
 * the HIR verifier resolve attribute, event, style property, animation and input names
 * here. Every lookup by name accepts any string and returns undefined for a name the
 * contract does not have.
 *
 * Attribute names are the camelCase names HIR uses (`debugName`, `holdMs`). A Vue
 * template attribute is converted to camelCase before the lookup. Event names are
 * those of the contract (`press`), without Solid's `on` prefix.
 */

import { assert } from "../support/assert.ts";
import type { HostElement } from "./ops-view.ts";
import {
  VOCAB_ACTION_HOLD_DEFAULT_MS,
  VOCAB_ANIMATABLE,
  VOCAB_BUTTONS,
  VOCAB_EASINGS,
  VOCAB_ELEMENTS,
  VOCAB_MOTION_DEFAULT_MIN_QUALITY,
  VOCAB_MOTION_LEVELS,
  VOCAB_MOTION_QUALITIES,
  VOCAB_MOTION_VALUES,
  VOCAB_NUMERIC_TYPES,
  VOCAB_RELATIVE_AXES,
  VOCAB_STYLE_PROPS,
  VOCAB_TRANSITION_MASK_BITS,
  VOCAB_UNIT_TYPES,
} from "./vocab.generated.ts";

export type NumericTypeName = (typeof VOCAB_NUMERIC_TYPES)[number];
export type UnitTypeName = (typeof VOCAB_UNIT_TYPES)[number]["name"];
export type MotionLevelName = (typeof VOCAB_MOTION_LEVELS)[number]["name"];
export type MotionQualityName = (typeof VOCAB_MOTION_QUALITIES)[number]["name"];

export type AttributeValueKind =
  /** A `StyleClass`. */
  | "style-class"
  /** An object of style properties. */
  | "style"
  | "string"
  /** An image source. */
  | "image"
  | "bool"
  /** A number of model-clock milliseconds. */
  | "milliseconds"
  /** A member of `BTN`: `button(name)`. */
  | "button"
  /** A string literal: `relativeAxis(name)`. */
  | "relative-axis"
  /** A string literal: `motionValue(name)`. */
  | "motion-value"
  /** A string literal: `motionQuality(name)`. */
  | "motion-quality";

export interface AttributeVocab {
  readonly name: string;
  readonly value: AttributeValueKind;
  /** `constant`: the value is known at compile time. `reactive`: it may change while the element is mounted. */
  readonly evaluation: "constant" | "reactive";
  readonly required: boolean;
}

export interface PayloadParam {
  readonly name: string;
  readonly type: NumericTypeName;
}

export interface EventVocab {
  readonly name: string;
  /** The handler's parameters; null when the element's motion value selects them (`MotionValueVocab.payload`). */
  readonly payload: readonly PayloadParam[] | null;
}

export interface ElementVocab {
  /** The core's node type; null for an input handler, which creates no node. */
  readonly nodeType: number | null;
  readonly attributes: readonly AttributeVocab[];
  readonly events: readonly EventVocab[];
  /** The properties the element's `style` admits; null admits all. Empty for an element without `style`. */
  readonly styleProps: readonly string[] | null;
}

export interface StylePropVocab {
  readonly name: string;
  /** The core's property id. */
  readonly id: number;
  /** The type of the value in the core; an enum property stores its ordinal as i32. */
  readonly type: "f32" | "i32" | "u32";
  readonly unit: UnitTypeName | null;
}

export interface AnimatableVocab {
  /** Also a style property. */
  readonly name: string;
  readonly bit: number;
  /** Whether a style's transition can target it. `animate()` and baked timelines take every animatable property. */
  readonly transition: boolean;
}

export interface NamedId {
  readonly name: string;
  readonly id: number;
}

export interface ButtonVocab {
  readonly name: string;
  /** The button's bit in the button mask, as a mask value (`CIRCLE` is 0x2000). */
  readonly mask: number;
}

export interface MotionValueVocab extends NamedId {
  /** The lowest fusion level that provides the value. */
  readonly level: MotionLevelName;
  readonly payload: readonly PayloadParam[];
}

export interface MotionLevelVocab extends NamedId {
  readonly name: MotionLevelName;
}

export interface MotionQualityVocab extends NamedId {
  readonly name: MotionQualityName;
}

export interface UnitTypeVocab {
  readonly name: UnitTypeName;
  readonly base: NumericTypeName;
}

export interface HostVocab {
  element(element: HostElement): ElementVocab;
  hasAttribute(element: HostElement, name: string): boolean;
  attribute(element: HostElement, name: string): AttributeVocab | undefined;
  hasEvent(element: HostElement, name: string): boolean;
  event(element: HostElement, name: string): EventVocab | undefined;

  hasStyleProp(name: string): boolean;
  styleProp(name: string): StylePropVocab | undefined;
  /** Whether the element's `style` admits the property. */
  admitsStyleProp(element: HostElement, name: string): boolean;

  isAnimatable(name: string): boolean;
  animatable(name: string): AnimatableVocab | undefined;
  easing(name: string): NamedId | undefined;

  button(name: string): ButtonVocab | undefined;
  relativeAxis(name: string): NamedId | undefined;
  motionValue(name: string): MotionValueVocab | undefined;
  motionLevel(name: string): MotionLevelVocab | undefined;
  motionQuality(name: string): MotionQualityVocab | undefined;

  isNumericType(name: string): name is NumericTypeName;
  unitType(name: string): UnitTypeVocab | undefined;

  /** The number of animation bits a style's transition mask holds. */
  readonly transitionMaskBits: number;
  /** The hold delay of an `ActionHandler` that has a hold handler and no `holdMs`. */
  readonly actionHoldDefaultMs: number;
  /** The threshold of a `MotionHandler` without `minQuality`. */
  readonly motionDefaultMinQuality: MotionQualityName;
}

function byName<T extends { readonly name: string }>(entries: readonly T[]): ReadonlyMap<string, T> {
  const map = new Map(entries.map((entry) => [entry.name, entry]));
  assert(map.size === entries.length, "the generated vocabulary has a duplicate name");
  return map;
}

interface ElementIndex {
  readonly vocab: ElementVocab;
  readonly attributes: ReadonlyMap<string, AttributeVocab>;
  readonly events: ReadonlyMap<string, EventVocab>;
}

function indexElement(vocab: ElementVocab): ElementIndex {
  return { vocab, attributes: byName(vocab.attributes), events: byName(vocab.events) };
}

function createHostVocab(): HostVocab {
  const elements: Readonly<Record<HostElement, ElementIndex>> = {
    View: indexElement(VOCAB_ELEMENTS.View),
    Text: indexElement(VOCAB_ELEMENTS.Text),
    Image: indexElement(VOCAB_ELEMENTS.Image),
    ActionHandler: indexElement(VOCAB_ELEMENTS.ActionHandler),
    AxisHandler: indexElement(VOCAB_ELEMENTS.AxisHandler),
    MotionHandler: indexElement(VOCAB_ELEMENTS.MotionHandler),
  };
  const styleProps = byName<StylePropVocab>(VOCAB_STYLE_PROPS);
  const animatable = byName<AnimatableVocab>(VOCAB_ANIMATABLE);
  const easings = byName<NamedId>(VOCAB_EASINGS);
  const buttons = byName<ButtonVocab>(VOCAB_BUTTONS);
  const axes = byName<NamedId>(VOCAB_RELATIVE_AXES);
  const motionValues = byName<MotionValueVocab>(VOCAB_MOTION_VALUES);
  const motionLevels = byName<MotionLevelVocab>(VOCAB_MOTION_LEVELS);
  const motionQualities = byName<MotionQualityVocab>(VOCAB_MOTION_QUALITIES);
  const numericTypes: ReadonlySet<string> = new Set(VOCAB_NUMERIC_TYPES);
  const unitTypes = byName<UnitTypeVocab>(VOCAB_UNIT_TYPES);

  return {
    element: (element) => elements[element].vocab,
    hasAttribute: (element, name) => elements[element].attributes.has(name),
    attribute: (element, name) => elements[element].attributes.get(name),
    hasEvent: (element, name) => elements[element].events.has(name),
    event: (element, name) => elements[element].events.get(name),

    hasStyleProp: (name) => styleProps.has(name),
    styleProp: (name) => styleProps.get(name),
    admitsStyleProp: (element, name) => styleProps.has(name) && (elements[element].vocab.styleProps?.includes(name) ?? true),

    isAnimatable: (name) => animatable.has(name),
    animatable: (name) => animatable.get(name),
    easing: (name) => easings.get(name),

    button: (name) => buttons.get(name),
    relativeAxis: (name) => axes.get(name),
    motionValue: (name) => motionValues.get(name),
    motionLevel: (name) => motionLevels.get(name),
    motionQuality: (name) => motionQualities.get(name),

    isNumericType: (name): name is NumericTypeName => numericTypes.has(name),
    unitType: (name) => unitTypes.get(name),

    transitionMaskBits: VOCAB_TRANSITION_MASK_BITS,
    actionHoldDefaultMs: VOCAB_ACTION_HOLD_DEFAULT_MS,
    motionDefaultMinQuality: VOCAB_MOTION_DEFAULT_MIN_QUALITY,
  };
}

/** The maps are built once and never written again. */
export const hostVocab: HostVocab = createHostVocab();
