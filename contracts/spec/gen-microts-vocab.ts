// Generates microts/compiler/hir/vocab.generated.ts, the host vocabulary the
// MicroTS compiler checks attribute, event, style property and animation names
// against.
//
//   bun contracts/spec/gen-microts-vocab.ts
//
// The compiler type-checks under `noUncheckedIndexedAccess`, which spec.ts does
// not, so it reads this plain data instead of importing contracts/spec.
// tests/microts/hir/vocab.test.ts regenerates the file in memory and compares.

import { fileURLToPath } from "node:url";
import {
  ACTION_HOLD_DEFAULT_MS,
  MICROTS_ELEMENTS,
  MICROTS_INPUT_ELEMENTS,
  MICROTS_NUMERIC_TYPES,
  MICROTS_RELATIVE_AXES,
  MICROTS_STYLE_PROPS,
  MICROTS_UNIT_TYPES,
  type MicroTsNumericType,
} from "./microts.ts";
import {
  MOTION_DEFAULT_MIN_QUALITY,
  MOTION_LEVELS,
  MOTION_MIN_QUALITIES,
  MOTION_VALUES,
  motionValueParameters,
  type MotionValueName,
} from "./motion.ts";
import { ANIMATABLE, BTN, ENUMS, TRANSITION_MASK_ALL } from "./spec.ts";

const contract = { ...MICROTS_ELEMENTS, ...MICROTS_INPUT_ELEMENTS };
type Contract = typeof contract;

interface AttributeSpec {
  /** What the value denotes; the compiler's AttributeValueKind. */
  value: string;
  /** "constant": known at compile time. "reactive": may change while the element is mounted. */
  evaluation: "constant" | "reactive";
  required?: true;
}

/**
 * The value of each contract attribute. The prop types that
 * generateMicroTsComponentTypes() writes state the same facts for the
 * TypeScript checker: an attribute typed `MicroTsValue<T>` is reactive.
 */
const attributes: { [E in keyof Contract]: Record<Contract[E]["attributes"][number], AttributeSpec> } = {
  View: {
    class: { value: "style-class", evaluation: "reactive" },
    style: { value: "style", evaluation: "reactive" },
    focusable: { value: "bool", evaluation: "constant" },
    "debug-name": { value: "string", evaluation: "reactive" },
  },
  Text: {
    class: { value: "style-class", evaluation: "reactive" },
    style: { value: "style", evaluation: "reactive" },
  },
  Image: {
    class: { value: "style-class", evaluation: "reactive" },
    src: { value: "image", evaluation: "reactive" },
  },
  ActionHandler: {
    button: { value: "button", evaluation: "constant", required: true },
    active: { value: "bool", evaluation: "reactive" },
    latched: { value: "bool", evaluation: "constant" },
    holdMs: { value: "milliseconds", evaluation: "reactive" },
    repeatMs: { value: "milliseconds", evaluation: "reactive" },
  },
  AxisHandler: {
    axis: { value: "relative-axis", evaluation: "constant", required: true },
    active: { value: "bool", evaluation: "reactive" },
  },
  MotionHandler: {
    value: { value: "motion-value", evaluation: "constant", required: true },
    minQuality: { value: "motion-quality", evaluation: "constant" },
    active: { value: "bool", evaluation: "reactive" },
  },
};

type Payload = readonly (readonly [name: string, type: MicroTsNumericType])[];

/** Handler parameters of each contract event; null when the `value` attribute selects them (MOTION_VALUES). */
const events: { [E in keyof Contract]: Record<Contract[E]["events"][number], Payload | null> } = {
  View: { press: [] },
  Text: {},
  Image: {},
  ActionHandler: {
    press: [["pressed", "i32"], ["buttons", "i32"]],
    hold: [["held", "i32"], ["buttons", "i32"]],
    release: [["released", "i32"], ["buttons", "i32"]],
  },
  AxisHandler: { delta: [["delta", "i32"]] },
  MotionHandler: { update: null },
};

/** The names `animate()` takes. CubicBezier has none: only baked animation segments carry its control values. */
const easings: Record<Exclude<keyof typeof ENUMS.Easing, "CubicBezier">, string> = {
  Linear: "linear",
  EaseIn: "in",
  EaseOut: "out",
  EaseInOut: "in-out",
  OutBack: "out-back",
  Spring: "spring",
  SpringBouncy: "spring-bouncy",
};

/** HIR spells attributes in camelCase; Vue templates write the contract's `debug-name`. */
function camelCase(name: string): string {
  return name.split("-").map((part, index) => index === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1)).join("");
}

const text = (value: string): string => JSON.stringify(value);

function payloadText(payload: Payload): string {
  return `[${payload.map(([name, type]) => `{ name: ${text(name)}, type: ${text(type)} }`).join(", ")}]`;
}

function elementLines(element: keyof Contract): string[] {
  const spec: { nodeType?: number; attributes: readonly string[]; events: readonly string[]; styleProps?: readonly string[] } = contract[element];
  const attributeSpecs: Record<string, AttributeSpec> = attributes[element];
  const payloads: Record<string, Payload | null> = events[element];
  const styleProps = spec.attributes.includes("style") ? spec.styleProps ?? null : [];
  return [
    `  ${element}: {`,
    `    nodeType: ${spec.nodeType ?? null},`,
    "    attributes: [",
    ...spec.attributes.map(name => {
      const { value, evaluation, required = false } = attributeSpecs[name];
      return `      { name: ${text(camelCase(name))}, value: ${text(value)}, evaluation: ${text(evaluation)}, required: ${required} },`;
    }),
    "    ],",
    "    events: [",
    ...spec.events.map(name => {
      const payload = payloads[name];
      return `      { name: ${text(name)}, payload: ${payload === null ? "null" : payloadText(payload)} },`;
    }),
    "    ],",
    `    styleProps: ${styleProps === null ? "null" : `[${styleProps.map(text).join(", ")}]`},`,
    "  },",
  ];
}

/** An exported array with one entry per line. */
function table(doc: string, name: string, entries: readonly string[]): string[] {
  return ["", `/** ${doc} */`, `export const ${name} = [`, ...entries.map(entry => `  ${entry},`), "] as const;"];
}

const idEntries = (ids: Record<string, number>): string[] =>
  Object.entries(ids).map(([name, id]) => `{ name: ${text(name)}, id: ${id} }`);

export function generateMicroTsVocab(): string {
  const transitionBits = 32 - Math.clz32(TRANSITION_MASK_ALL);
  return [
    "// GENERATED — do not edit; run `bun contracts/spec/gen-microts-vocab.ts`.",
    "",
    "/**",
    " * Host elements. `nodeType` is null for an input handler, which creates no node;",
    " * a null `payload` is selected by the `value` attribute (VOCAB_MOTION_VALUES);",
    " * null `styleProps` admit every style property.",
    " */",
    "export const VOCAB_ELEMENTS = {",
    ...(Object.keys(contract) as (keyof Contract)[]).flatMap(elementLines),
    "} as const;",
    ...table("Style properties: core property id, storage type and the unit of the value.", "VOCAB_STYLE_PROPS",
      Object.entries(MICROTS_STYLE_PROPS).map(([name, prop]) =>
        `{ name: ${text(name)}, id: ${prop.id}, type: ${text(prop.type)}, unit: ${prop.unit ? text(prop.unit) : "null"} }`)),
    ...table("Animatable style properties in animation-bit order. `transition`: the bit fits the style table's transition mask.", "VOCAB_ANIMATABLE",
      ANIMATABLE.map((name, bit) => `{ name: ${text(name)}, bit: ${bit}, transition: ${bit < transitionBits} }`)),
    "",
    "/** Width of the transition mask: an animatable property with this bit or a higher one is no transition target. */",
    `export const VOCAB_TRANSITION_MASK_BITS = ${transitionBits};`,
    ...table("Easing names of `animate()`.", "VOCAB_EASINGS",
      Object.entries(easings).map(([core, name]) => `{ name: ${text(name)}, id: ${ENUMS.Easing[core as keyof typeof easings]} }`)),
    ...table("Members of `BTN`: the bit each button sets in the button mask.", "VOCAB_BUTTONS",
      Object.entries(BTN).map(([name, mask]) => `{ name: ${text(name)}, mask: 0x${mask.toString(16).padStart(4, "0")} }`)),
    ...table("Relative axes of `AxisHandler`.", "VOCAB_RELATIVE_AXES", idEntries(MICROTS_RELATIVE_AXES)),
    ...table("Motion values of `MotionHandler`: the fusion level a driver needs to provide and the `update` handler's parameters.", "VOCAB_MOTION_VALUES",
      (Object.keys(MOTION_VALUES) as MotionValueName[]).map(name => {
        const { id, level } = MOTION_VALUES[name];
        const payload = motionValueParameters(name).map(parameter => `{ name: ${text(parameter.name)}, type: ${text(parameter.type)} }`);
        return `{ name: ${text(name)}, id: ${id}, level: ${text(level)}, payload: [${payload.join(", ")}] }`;
      })),
    ...table("Fusion levels; each provides the values of the levels before it.", "VOCAB_MOTION_LEVELS", idEntries(MOTION_LEVELS)),
    ...table("Quality thresholds of `minQuality`, lowest first.", "VOCAB_MOTION_QUALITIES", idEntries(MOTION_MIN_QUALITIES)),
    "",
    "/** The threshold of a `MotionHandler` without `minQuality`. */",
    `export const VOCAB_MOTION_DEFAULT_MIN_QUALITY = ${text(MOTION_DEFAULT_MIN_QUALITY)};`,
    "",
    "/** The hold delay of an `ActionHandler` with a hold handler and no `holdMs`, in milliseconds. */",
    `export const VOCAB_ACTION_HOLD_DEFAULT_MS = ${ACTION_HOLD_DEFAULT_MS};`,
    "",
    "/** Numeric type names. */",
    `export const VOCAB_NUMERIC_TYPES = [${MICROTS_NUMERIC_TYPES.map(text).join(", ")}] as const;`,
    ...table("Unit types and the numeric type each one wraps.", "VOCAB_UNIT_TYPES",
      Object.entries(MICROTS_UNIT_TYPES).map(([name, unit]) => `{ name: ${text(name)}, base: ${text(unit.base)} }`)),
  ].join("\n") + "\n";
}

if (import.meta.main) {
  const out = fileURLToPath(new URL("../../microts/compiler/hir/vocab.generated.ts", import.meta.url));
  await Bun.write(out, generateMicroTsVocab());
  console.log(`wrote ${out}`);
}
