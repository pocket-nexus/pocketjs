import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { generateMicroTsVocab } from "../../../contracts/spec/gen-microts-vocab.ts";
import { MICROTS_NUMERIC_TYPES, MICROTS_RELATIVE_AXES, MICROTS_UNIT_TYPES } from "../../../contracts/spec/microts.ts";
import { MOTION_LEVELS, MOTION_MIN_QUALITIES, MOTION_VALUES } from "../../../contracts/spec/motion.ts";
import { ANIMATABLE, BTN, ENUMS, NODE_TYPE, PROP, PROP_VALUE_KIND, VALUE_KIND } from "../../../contracts/spec/spec.ts";
import type { EasingName } from "../../../framework/src/animation.ts";
import { HOST_ELEMENTS, isNodeElement } from "../../../microts/compiler/hir/ops-view.ts";
import {
  VOCAB_ANIMATABLE,
  VOCAB_BUTTONS,
  VOCAB_EASINGS,
  VOCAB_ELEMENTS,
  VOCAB_MOTION_LEVELS,
  VOCAB_MOTION_QUALITIES,
  VOCAB_MOTION_VALUES,
  VOCAB_NUMERIC_TYPES,
  VOCAB_RELATIVE_AXES,
  VOCAB_STYLE_PROPS,
  VOCAB_UNIT_TYPES,
} from "../../../microts/compiler/hir/vocab.generated.ts";
import { hostVocab, type AttributeValueKind, type StylePropVocab } from "../../../microts/compiler/hir/vocab.ts";

const root = resolve(import.meta.dir, "../../..");
const read = (path: string): string => readFileSync(resolve(root, path), "utf8");

test("vocab.generated.ts matches its generator (run `bun contracts/spec/gen-microts-vocab.ts`)", () => {
  expect(read("microts/compiler/hir/vocab.generated.ts")).toBe(generateMicroTsVocab());
});

describe("elements", () => {
  test("the table has the elements of ops-view.ts", () => {
    expect(Object.keys(VOCAB_ELEMENTS)).toEqual([...HOST_ELEMENTS]);
    for (const element of HOST_ELEMENTS) expect(hostVocab.element(element).nodeType !== null).toBe(isNodeElement(element));
    expect(hostVocab.element("View").nodeType).toBe(NODE_TYPE.view);
    expect(hostVocab.element("Text").nodeType).toBe(NODE_TYPE.text);
    expect(hostVocab.element("Image").nodeType).toBe(NODE_TYPE.image);
  });

  test("attributes", () => {
    expect(hostVocab.attribute("View", "focusable")).toEqual({ name: "focusable", value: "bool", evaluation: "constant", required: false });
    expect(hostVocab.attribute("ActionHandler", "button")).toEqual({ name: "button", value: "button", evaluation: "constant", required: true });
    expect(hostVocab.attribute("ActionHandler", "holdMs")?.evaluation).toBe("reactive");
    expect(hostVocab.hasAttribute("Image", "style")).toBe(false);
  });

  // The prop types give `class`, `src` and `debug-name` the same type, string.
  test("attributes whose value is a string differ in kind", () => {
    for (const element of ["View", "Text", "Image"] as const) {
      expect(hostVocab.attribute(element, "class")?.value).toBe("style-class");
    }
    expect(hostVocab.attribute("Image", "src")?.value).toBe("image");
    expect(hostVocab.attribute("View", "debugName")?.value).toBe("string");
  });

  test("attribute names are camelCase", () => {
    expect(hostVocab.hasAttribute("View", "debugName")).toBe(true);
    expect(hostVocab.hasAttribute("View", "debug-name")).toBe(false);
  });

  test("events", () => {
    expect(hostVocab.hasEvent("View", "press")).toBe(true);
    expect(hostVocab.event("View", "press")?.payload).toEqual([]);
    expect(hostVocab.hasEvent("Text", "press")).toBe(false);
    expect(hostVocab.event("AxisHandler", "delta")?.payload).toEqual([{ name: "delta", type: "i32" }]);
    expect(hostVocab.event("MotionHandler", "update")?.payload).toBeNull();
  });
});

describe("style properties", () => {
  test("ids, storage types and units", () => {
    expect(VOCAB_STYLE_PROPS.map((prop): string => prop.name)).toEqual(Object.keys(PROP));
    expect(hostVocab.styleProp("width")).toEqual({ name: "width", id: PROP.width, type: "f32", unit: "Px" });
    expect(hostVocab.styleProp("rotate")?.unit).toBe("Deg");
    expect(hostVocab.styleProp("bgColor")).toEqual({ name: "bgColor", id: PROP.bgColor, type: "u32", unit: "Color" });
    expect(hostVocab.styleProp("zIndex")).toEqual({ name: "zIndex", id: PROP.zIndex, type: "i32", unit: null });
  });

  test("every id and storage type is the core's", () => {
    for (const { name, id, type } of VOCAB_STYLE_PROPS) {
      const stored = { [VALUE_KIND.f32]: "f32", [VALUE_KIND.color]: "u32", [VALUE_KIND.int]: "i32" }[PROP_VALUE_KIND[name]];
      expect({ name, id, type: String(type) }).toEqual({ name, id: PROP[name], type: String(stored) });
    }
  });

  test("the properties an element admits", () => {
    expect(hostVocab.element("Text").styleProps).toEqual(["textColor", "opacity"]);
    expect(hostVocab.admitsStyleProp("Text", "opacity")).toBe(true);
    expect(hostVocab.admitsStyleProp("Text", "width")).toBe(false);
    expect(hostVocab.admitsStyleProp("View", "width")).toBe(true);
    expect(hostVocab.admitsStyleProp("View", "nope")).toBe(false);
    expect(hostVocab.admitsStyleProp("Image", "width")).toBe(false);
  });
});

describe("animation", () => {
  test("bits follow ANIMATABLE and the transition mask holds the first 32", () => {
    expect(hostVocab.transitionMaskBits).toBe(32);
    expect(VOCAB_ANIMATABLE.map((entry): string => entry.name)).toEqual([...ANIMATABLE]);
    ANIMATABLE.forEach((name, bit) => {
      expect(hostVocab.animatable(name)).toEqual({ name, bit, transition: bit < 32 });
      expect(hostVocab.hasStyleProp(name)).toBe(true);
    });
    expect(hostVocab.animatable("scaleY")?.transition).toBe(true);
    expect(hostVocab.animatable("rotateX")?.transition).toBe(false);
    expect(hostVocab.isAnimatable("originX")).toBe(false);
  });

  test("easing names are those of the framework's animate()", () => {
    const expected: Record<EasingName, number> = {
      linear: ENUMS.Easing.Linear,
      in: ENUMS.Easing.EaseIn,
      out: ENUMS.Easing.EaseOut,
      "in-out": ENUMS.Easing.EaseInOut,
      "out-back": ENUMS.Easing.OutBack,
      spring: ENUMS.Easing.Spring,
      "spring-bouncy": ENUMS.Easing.SpringBouncy,
    };
    const actual: Record<string, number> = Object.fromEntries(VOCAB_EASINGS.map(({ name, id }) => [name, id]));
    expect(actual).toEqual(expected);
  });
});

test("input names", () => {
  expect(hostVocab.button("CIRCLE")).toEqual({ name: "CIRCLE", mask: BTN.CIRCLE });
  expect(hostVocab.button("CIRCLE")?.mask).toBe(0x2000);
  expect(hostVocab.relativeAxis("secondary")?.id).toBe(1);
  expect(hostVocab.motionValue("heading")?.level).toBe("geomagnetic");
  expect(hostVocab.motionLevel("geomagnetic")?.id).toBe(3);
  expect(hostVocab.motionQuality(hostVocab.motionDefaultMinQuality)?.id).toBe(2);
  expect(hostVocab.motionQuality("unavailable")).toBeUndefined();
  expect(hostVocab.actionHoldDefaultMs).toBe(500);
});

/** An entry list as an object, for comparison with the contract's tables. */
const table = (entries: readonly (readonly [string, string | number])[]): Record<string, string | number> => Object.fromEntries(entries);

test("every button, axis and motion entry is the contract's", () => {
  expect(table(VOCAB_BUTTONS.map(({ name, mask }) => [name, mask]))).toEqual(BTN);
  expect(table(VOCAB_RELATIVE_AXES.map(({ name, id }) => [name, id]))).toEqual(MICROTS_RELATIVE_AXES);
  expect(table(VOCAB_MOTION_LEVELS.map(({ name, id }) => [name, id]))).toEqual(MOTION_LEVELS);
  expect(table(VOCAB_MOTION_QUALITIES.map(({ name, id }) => [name, id]))).toEqual(MOTION_MIN_QUALITIES);
  expect(VOCAB_MOTION_VALUES.map((value): string => value.name)).toEqual(Object.keys(MOTION_VALUES));
  for (const { name, id, level } of VOCAB_MOTION_VALUES) {
    expect({ name, id, level }).toEqual({ name, id: MOTION_VALUES[name].id, level: MOTION_VALUES[name].level });
  }
});

test("numeric and unit types", () => {
  expect([...VOCAB_NUMERIC_TYPES]).toEqual([...MICROTS_NUMERIC_TYPES]);
  expect(VOCAB_UNIT_TYPES.map((unit): string => unit.name)).toEqual(Object.keys(MICROTS_UNIT_TYPES));
  for (const { name, base } of VOCAB_UNIT_TYPES) expect({ name, base }).toEqual({ name, base: MICROTS_UNIT_TYPES[name].base });
  expect(hostVocab.isNumericType("usize")).toBe(true);
  expect(hostVocab.isNumericType("number")).toBe(false);
  expect(hostVocab.unitType("Color")?.base).toBe("u32");
  expect(hostVocab.unitType("Ms")?.base).toBe("f32");
});

test("names of Object.prototype are unknown", () => {
  for (const name of ["toString", "constructor", "__proto__", ""]) {
    for (const element of HOST_ELEMENTS) {
      expect(hostVocab.attribute(element, name)).toBeUndefined();
      expect(hostVocab.event(element, name)).toBeUndefined();
    }
    expect(hostVocab.styleProp(name)).toBeUndefined();
    expect(hostVocab.animatable(name)).toBeUndefined();
    expect(hostVocab.easing(name)).toBeUndefined();
    expect(hostVocab.button(name)).toBeUndefined();
    expect(hostVocab.relativeAxis(name)).toBeUndefined();
    expect(hostVocab.motionValue(name)).toBeUndefined();
    expect(hostVocab.motionQuality(name)).toBeUndefined();
    expect(hostVocab.unitType(name)).toBeUndefined();
  }
});

// The generator states each attribute's value kind and evaluation and each event's payload in its own
// tables; the prop types an author's program is checked against state them as types.
describe("the table agrees with the component prop types", () => {
  const path = "framework/src/component-types-microts.ts";
  const file = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true);

  /** The groups of members a declaration can have: one per union alternative. */
  function alternatives(name: string): ts.PropertySignature[][] {
    for (const statement of file.statements) {
      if (ts.isInterfaceDeclaration(statement) && statement.name.text === name) return [statement.members.filter(ts.isPropertySignature)];
      if (ts.isTypeAliasDeclaration(statement) && statement.name.text === name) return alternativesOf(statement.type);
    }
    throw new Error(`${path} does not declare ${name}`);
  }
  function alternativesOf(type: ts.TypeNode): ts.PropertySignature[][] {
    if (ts.isParenthesizedTypeNode(type)) return alternativesOf(type.type);
    if (ts.isTypeLiteralNode(type)) return [type.members.filter(ts.isPropertySignature)];
    if (ts.isUnionTypeNode(type)) return type.types.flatMap(alternativesOf);
    if (ts.isIntersectionTypeNode(type)) {
      return type.types.map(alternativesOf).reduce((left, right) => left.flatMap((a) => right.map((b) => [...a, ...b])));
    }
    if (ts.isTypeReferenceNode(type)) return alternatives(type.typeName.getText(file));
    throw new Error(`unexpected type ${type.getText(file)}`);
  }

  const nameOf = (member: ts.PropertySignature): string => {
    const name = ts.isStringLiteral(member.name) ? member.name.text : member.name.getText(file);
    return name === "debug-name" ? "debugName" : name;
  };
  const isReactive = (member: ts.PropertySignature): boolean =>
    member.type !== undefined && ts.isTypeReferenceNode(member.type) && member.type.typeName.getText(file) === "MicroTsValue";
  /** The type an attribute's value has: `T` of a `MicroTsValue<T>`, else the declared type. */
  const valueTypeOf = (member: ts.PropertySignature): string | undefined => {
    const type = member.type;
    return type !== undefined && ts.isTypeReferenceNode(type) && isReactive(member) ? type.typeArguments?.[0]?.getText(file) : type?.getText(file);
  };
  const union = (entries: readonly { readonly name: string }[]): string[] => entries.map(({ name }) => `"${name}"`);
  /** The types a value kind has over the alternatives of an element's props. */
  const typesOfKind: Record<AttributeValueKind, readonly string[]> = {
    "style-class": ["string"],
    style: ["MicroTsStyleProps", "MicroTsTextStyleProps"],
    string: ["string"],
    image: ["string"],
    bool: ["boolean", "true", "false"],
    milliseconds: ["number"],
    button: ["number"],
    "relative-axis": [union(VOCAB_RELATIVE_AXES).join(" | ")],
    "motion-value": union(VOCAB_MOTION_VALUES),
    "motion-quality": [union(VOCAB_MOTION_QUALITIES).join(" | ")],
  };
  const payloadOf = (member: ts.PropertySignature): { name: string; type: string }[] | undefined =>
    member.type !== undefined && ts.isFunctionTypeNode(member.type)
      ? member.type.parameters.map((p) => ({ name: p.name.getText(file), type: p.type?.getText(file) ?? "" }))
      : undefined;
  const eventProp = (event: string): string => `on${event.charAt(0).toUpperCase()}${event.slice(1)}`;
  const literal = (member: ts.PropertySignature | undefined): string | undefined =>
    member?.type && ts.isLiteralTypeNode(member.type) && ts.isStringLiteral(member.type.literal) ? member.type.literal.text : undefined;

  test("style properties", () => {
    const typeOf = ({ unit, type }: StylePropVocab): string =>
      unit === "Color" ? "Color" : unit !== null ? `${unit} | MicroTsIntegerInput` : type === "f32" ? "MicroTsFloatInput" : type;
    const declared = alternatives("MicroTsStyleProps").flat().map((member) => [nameOf(member), member.type?.getText(file) ?? ""]);
    expect(VOCAB_STYLE_PROPS.map((prop) => [prop.name, typeOf(prop)])).toEqual(declared);
  });

  for (const element of HOST_ELEMENTS) {
    test(element, () => {
      const vocab = hostVocab.element(element);
      const groups = alternatives(`MicroTs${element}Props`);
      const declared = new Set(groups.flat().map(nameOf));
      expect([...declared].sort()).toEqual([...vocab.attributes.map((a) => a.name), ...vocab.events.map((e) => eventProp(e.name))].sort());

      for (const attribute of vocab.attributes) {
        const members = groups.map((group) => group.find((member) => nameOf(member) === attribute.name));
        for (const member of members) {
          expect(member && isReactive(member)).toBe(attribute.evaluation === "reactive");
          expect(typesOfKind[attribute.value]).toContain((member && valueTypeOf(member)) ?? "");
        }
        expect(members.every((member) => member?.questionToken === undefined)).toBe(attribute.required);
      }
      const motionNames: string[] = [];
      const checkedEvents = new Set<string>();
      for (const group of groups) {
        for (const event of vocab.events) {
          const member = group.find((candidate) => nameOf(candidate) === eventProp(event.name));
          if (member?.type?.kind === ts.SyntaxKind.NeverKeyword) continue; // `onPress` of a View that is not focusable
          const payload = member && payloadOf(member);
          expect(payload).toBeDefined();
          const motion = literal(group.find((member) => nameOf(member) === "value"));
          if (motion !== undefined) motionNames.push(motion);
          const expected = event.payload ?? hostVocab.motionValue(motion ?? "")?.payload;
          expect(expected?.map(({ name, type }) => ({ name, type: String(type) }))).toEqual(payload);
          checkedEvents.add(event.name);
        }
      }
      expect([...checkedEvents]).toEqual(vocab.events.map((event) => event.name));
      if (element === "MotionHandler") expect(motionNames).toEqual(VOCAB_MOTION_VALUES.map((value) => value.name));
    });
  }
});
