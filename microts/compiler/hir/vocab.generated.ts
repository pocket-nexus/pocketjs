// GENERATED — do not edit; run `bun contracts/spec/gen-microts-vocab.ts`.

/**
 * Host elements. `nodeType` is null for an input handler, which creates no node;
 * a null `payload` is selected by the `value` attribute (VOCAB_MOTION_VALUES);
 * null `styleProps` admit every style property.
 */
export const VOCAB_ELEMENTS = {
  View: {
    nodeType: 0,
    attributes: [
      { name: "class", value: "style-class", evaluation: "reactive", required: false },
      { name: "style", value: "style", evaluation: "reactive", required: false },
      { name: "focusable", value: "bool", evaluation: "constant", required: false },
      { name: "debugName", value: "string", evaluation: "reactive", required: false },
    ],
    events: [
      { name: "press", payload: [] },
    ],
    styleProps: null,
  },
  Text: {
    nodeType: 1,
    attributes: [
      { name: "class", value: "style-class", evaluation: "reactive", required: false },
      { name: "style", value: "style", evaluation: "reactive", required: false },
    ],
    events: [
    ],
    styleProps: ["textColor", "opacity"],
  },
  Image: {
    nodeType: 2,
    attributes: [
      { name: "class", value: "style-class", evaluation: "reactive", required: false },
      { name: "src", value: "image", evaluation: "reactive", required: false },
    ],
    events: [
    ],
    styleProps: [],
  },
  ActionHandler: {
    nodeType: null,
    attributes: [
      { name: "button", value: "button", evaluation: "constant", required: true },
      { name: "active", value: "bool", evaluation: "reactive", required: false },
      { name: "latched", value: "bool", evaluation: "constant", required: false },
      { name: "holdMs", value: "milliseconds", evaluation: "reactive", required: false },
      { name: "repeatMs", value: "milliseconds", evaluation: "reactive", required: false },
    ],
    events: [
      { name: "press", payload: [{ name: "pressed", type: "i32" }, { name: "buttons", type: "i32" }] },
      { name: "hold", payload: [{ name: "held", type: "i32" }, { name: "buttons", type: "i32" }] },
      { name: "release", payload: [{ name: "released", type: "i32" }, { name: "buttons", type: "i32" }] },
    ],
    styleProps: [],
  },
  AxisHandler: {
    nodeType: null,
    attributes: [
      { name: "axis", value: "relative-axis", evaluation: "constant", required: true },
      { name: "active", value: "bool", evaluation: "reactive", required: false },
    ],
    events: [
      { name: "delta", payload: [{ name: "delta", type: "i32" }] },
    ],
    styleProps: [],
  },
  MotionHandler: {
    nodeType: null,
    attributes: [
      { name: "value", value: "motion-value", evaluation: "constant", required: true },
      { name: "minQuality", value: "motion-quality", evaluation: "constant", required: false },
      { name: "active", value: "bool", evaluation: "reactive", required: false },
    ],
    events: [
      { name: "update", payload: null },
    ],
    styleProps: [],
  },
} as const;

/** Style properties: core property id, storage type and the unit of the value. */
export const VOCAB_STYLE_PROPS = [
  { name: "width", id: 1, type: "f32", unit: "Px" },
  { name: "height", id: 2, type: "f32", unit: "Px" },
  { name: "minW", id: 3, type: "f32", unit: "Px" },
  { name: "minH", id: 4, type: "f32", unit: "Px" },
  { name: "maxW", id: 5, type: "f32", unit: "Px" },
  { name: "maxH", id: 6, type: "f32", unit: "Px" },
  { name: "paddingT", id: 8, type: "f32", unit: "Px" },
  { name: "paddingR", id: 9, type: "f32", unit: "Px" },
  { name: "paddingB", id: 10, type: "f32", unit: "Px" },
  { name: "paddingL", id: 11, type: "f32", unit: "Px" },
  { name: "marginT", id: 12, type: "f32", unit: "Px" },
  { name: "marginR", id: 13, type: "f32", unit: "Px" },
  { name: "marginB", id: 14, type: "f32", unit: "Px" },
  { name: "marginL", id: 15, type: "f32", unit: "Px" },
  { name: "gap", id: 16, type: "f32", unit: "Px" },
  { name: "flexDir", id: 17, type: "i32", unit: null },
  { name: "justify", id: 18, type: "i32", unit: null },
  { name: "align", id: 19, type: "i32", unit: null },
  { name: "grow", id: 20, type: "f32", unit: null },
  { name: "shrink", id: 21, type: "f32", unit: null },
  { name: "basis", id: 22, type: "f32", unit: "Px" },
  { name: "flexWrap", id: 23, type: "i32", unit: null },
  { name: "posType", id: 24, type: "i32", unit: null },
  { name: "insetT", id: 25, type: "f32", unit: "Px" },
  { name: "insetR", id: 26, type: "f32", unit: "Px" },
  { name: "insetB", id: 27, type: "f32", unit: "Px" },
  { name: "insetL", id: 28, type: "f32", unit: "Px" },
  { name: "display", id: 29, type: "i32", unit: null },
  { name: "overflow", id: 30, type: "i32", unit: null },
  { name: "zIndex", id: 31, type: "i32", unit: null },
  { name: "hitPass", id: 32, type: "i32", unit: null },
  { name: "contain", id: 33, type: "i32", unit: null },
  { name: "bgColor", id: 64, type: "u32", unit: "Color" },
  { name: "gradFrom", id: 65, type: "u32", unit: "Color" },
  { name: "gradTo", id: 66, type: "u32", unit: "Color" },
  { name: "gradDir", id: 67, type: "i32", unit: null },
  { name: "radius", id: 68, type: "f32", unit: "Px" },
  { name: "opacity", id: 69, type: "f32", unit: null },
  { name: "borderColor", id: 70, type: "u32", unit: "Color" },
  { name: "borderWidth", id: 71, type: "f32", unit: "Px" },
  { name: "shadow", id: 72, type: "i32", unit: null },
  { name: "bevelOuterLight", id: 77, type: "u32", unit: "Color" },
  { name: "bevelOuterDark", id: 78, type: "u32", unit: "Color" },
  { name: "bevelInnerLight", id: 79, type: "u32", unit: "Color" },
  { name: "bevelInnerDark", id: 80, type: "u32", unit: "Color" },
  { name: "bevelWidth", id: 81, type: "f32", unit: "Px" },
  { name: "gradVia", id: 82, type: "u32", unit: "Color" },
  { name: "gradViaPos", id: 83, type: "f32", unit: null },
  { name: "cursor", id: 84, type: "i32", unit: null },
  { name: "textColor", id: 96, type: "u32", unit: "Color" },
  { name: "fontSlot", id: 97, type: "i32", unit: null },
  { name: "textAlign", id: 98, type: "i32", unit: null },
  { name: "lineHeight", id: 99, type: "f32", unit: "Px" },
  { name: "tracking", id: 100, type: "f32", unit: "Px" },
  { name: "textWrap", id: 101, type: "i32", unit: null },
  { name: "textGroup", id: 102, type: "i32", unit: null },
  { name: "translateX", id: 128, type: "f32", unit: "Px" },
  { name: "translateY", id: 129, type: "f32", unit: "Px" },
  { name: "scale", id: 130, type: "f32", unit: null },
  { name: "rotate", id: 131, type: "f32", unit: "Deg" },
  { name: "scaleX", id: 132, type: "f32", unit: null },
  { name: "scaleY", id: 133, type: "f32", unit: null },
  { name: "originX", id: 134, type: "f32", unit: null },
  { name: "originY", id: 135, type: "f32", unit: null },
  { name: "rotateX", id: 136, type: "f32", unit: "Deg" },
  { name: "rotateY", id: 137, type: "f32", unit: "Deg" },
  { name: "translateZ", id: 138, type: "f32", unit: "Px" },
  { name: "perspective", id: 139, type: "f32", unit: "Px" },
  { name: "arcStart", id: 140, type: "f32", unit: "Deg" },
  { name: "arcSweep", id: 141, type: "f32", unit: "Deg" },
  { name: "arcWidth", id: 142, type: "f32", unit: "Px" },
  { name: "skewX", id: 143, type: "f32", unit: "Deg" },
] as const;

/** Animatable style properties in animation-bit order. `transition`: the bit fits the style table's transition mask. */
export const VOCAB_ANIMATABLE = [
  { name: "width", bit: 0, transition: true },
  { name: "height", bit: 1, transition: true },
  { name: "paddingT", bit: 2, transition: true },
  { name: "paddingR", bit: 3, transition: true },
  { name: "paddingB", bit: 4, transition: true },
  { name: "paddingL", bit: 5, transition: true },
  { name: "marginT", bit: 6, transition: true },
  { name: "marginR", bit: 7, transition: true },
  { name: "marginB", bit: 8, transition: true },
  { name: "marginL", bit: 9, transition: true },
  { name: "gap", bit: 10, transition: true },
  { name: "basis", bit: 11, transition: true },
  { name: "insetT", bit: 12, transition: true },
  { name: "insetR", bit: 13, transition: true },
  { name: "insetB", bit: 14, transition: true },
  { name: "insetL", bit: 15, transition: true },
  { name: "bgColor", bit: 16, transition: true },
  { name: "gradFrom", bit: 17, transition: true },
  { name: "gradTo", bit: 18, transition: true },
  { name: "radius", bit: 19, transition: true },
  { name: "opacity", bit: 20, transition: true },
  { name: "borderColor", bit: 21, transition: true },
  { name: "borderWidth", bit: 22, transition: true },
  { name: "textColor", bit: 23, transition: true },
  { name: "lineHeight", bit: 24, transition: true },
  { name: "tracking", bit: 25, transition: true },
  { name: "translateX", bit: 26, transition: true },
  { name: "translateY", bit: 27, transition: true },
  { name: "scale", bit: 28, transition: true },
  { name: "rotate", bit: 29, transition: true },
  { name: "scaleX", bit: 30, transition: true },
  { name: "scaleY", bit: 31, transition: true },
  { name: "rotateX", bit: 32, transition: false },
  { name: "rotateY", bit: 33, transition: false },
  { name: "translateZ", bit: 34, transition: false },
  { name: "arcStart", bit: 35, transition: false },
  { name: "arcSweep", bit: 36, transition: false },
  { name: "arcWidth", bit: 37, transition: false },
  { name: "skewX", bit: 38, transition: false },
] as const;

/** Width of the transition mask: an animatable property with this bit or a higher one is no transition target. */
export const VOCAB_TRANSITION_MASK_BITS = 32;

/** Easing names of `animate()`. */
export const VOCAB_EASINGS = [
  { name: "linear", id: 0 },
  { name: "in", id: 1 },
  { name: "out", id: 2 },
  { name: "in-out", id: 3 },
  { name: "out-back", id: 4 },
  { name: "spring", id: 5 },
  { name: "spring-bouncy", id: 6 },
] as const;

/** Members of `BTN`: the bit each button sets in the button mask. */
export const VOCAB_BUTTONS = [
  { name: "SELECT", mask: 0x0001 },
  { name: "START", mask: 0x0008 },
  { name: "UP", mask: 0x0010 },
  { name: "RIGHT", mask: 0x0020 },
  { name: "DOWN", mask: 0x0040 },
  { name: "LEFT", mask: 0x0080 },
  { name: "LTRIGGER", mask: 0x0100 },
  { name: "RTRIGGER", mask: 0x0200 },
  { name: "ZL", mask: 0x0400 },
  { name: "ZR", mask: 0x0800 },
  { name: "TRIANGLE", mask: 0x1000 },
  { name: "CIRCLE", mask: 0x2000 },
  { name: "CROSS", mask: 0x4000 },
  { name: "SQUARE", mask: 0x8000 },
] as const;

/** Relative axes of `AxisHandler`. */
export const VOCAB_RELATIVE_AXES = [
  { name: "primary", id: 0 },
  { name: "secondary", id: 1 },
] as const;

/** Motion values of `MotionHandler`: the fusion level a driver needs to provide and the `update` handler's parameters. */
export const VOCAB_MOTION_VALUES = [
  { name: "gravityDirection", id: 0, level: "gravity", payload: [{ name: "x", type: "f32" }, { name: "y", type: "f32" }, { name: "z", type: "f32" }, { name: "quality", type: "u8" }, { name: "timestamp", type: "u64" }] },
  { name: "inclination", id: 1, level: "gravity", payload: [{ name: "degrees", type: "f32" }, { name: "quality", type: "u8" }, { name: "timestamp", type: "u64" }] },
  { name: "linearAcceleration", id: 2, level: "inertial", payload: [{ name: "x", type: "f32" }, { name: "y", type: "f32" }, { name: "z", type: "f32" }, { name: "quality", type: "u8" }, { name: "timestamp", type: "u64" }] },
  { name: "rotationRate", id: 3, level: "inertial", payload: [{ name: "x", type: "f32" }, { name: "y", type: "f32" }, { name: "z", type: "f32" }, { name: "quality", type: "u8" }, { name: "timestamp", type: "u64" }] },
  { name: "orientation", id: 4, level: "inertial", payload: [{ name: "w", type: "f32" }, { name: "x", type: "f32" }, { name: "y", type: "f32" }, { name: "z", type: "f32" }, { name: "quality", type: "u8" }, { name: "referenceFrame", type: "u8" }, { name: "epoch", type: "u32" }, { name: "timestamp", type: "u64" }] },
  { name: "heading", id: 5, level: "geomagnetic", payload: [{ name: "degrees", type: "f32" }, { name: "accuracy", type: "f32" }, { name: "quality", type: "u8" }, { name: "referenceFrame", type: "u8" }, { name: "timestamp", type: "u64" }] },
  { name: "screenRotation", id: 6, level: "gravity", payload: [{ name: "degrees", type: "f32" }, { name: "quality", type: "u8" }, { name: "timestamp", type: "u64" }] },
  { name: "tilt", id: 7, level: "gravity", payload: [{ name: "beta", type: "f32" }, { name: "gamma", type: "f32" }, { name: "quality", type: "u8" }, { name: "timestamp", type: "u64" }] },
  { name: "angles", id: 8, level: "inertial", payload: [{ name: "alpha", type: "f32" }, { name: "beta", type: "f32" }, { name: "gamma", type: "f32" }, { name: "quality", type: "u8" }, { name: "referenceFrame", type: "u8" }, { name: "epoch", type: "u32" }, { name: "timestamp", type: "u64" }] },
] as const;

/** Fusion levels; each provides the values of the levels before it. */
export const VOCAB_MOTION_LEVELS = [
  { name: "gravity", id: 1 },
  { name: "inertial", id: 2 },
  { name: "geomagnetic", id: 3 },
] as const;

/** Quality thresholds of `minQuality`, lowest first. */
export const VOCAB_MOTION_QUALITIES = [
  { name: "unreliable", id: 1 },
  { name: "low", id: 2 },
  { name: "medium", id: 3 },
  { name: "high", id: 4 },
] as const;

/** The threshold of a `MotionHandler` without `minQuality`. */
export const VOCAB_MOTION_DEFAULT_MIN_QUALITY = "low";

/** The hold delay of an `ActionHandler` with a hold handler and no `holdMs`, in milliseconds. */
export const VOCAB_ACTION_HOLD_DEFAULT_MS = 500;

/** Numeric type names. */
export const VOCAB_NUMERIC_TYPES = ["i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64", "usize", "f32", "f64"] as const;

/** Unit types and the numeric type each one wraps. */
export const VOCAB_UNIT_TYPES = [
  { name: "Px", base: "f32" },
  { name: "Ms", base: "f32" },
  { name: "Deg", base: "f32" },
  { name: "Color", base: "u32" },
] as const;
