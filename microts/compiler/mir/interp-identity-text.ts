// The text of a stale read: the place, the two values, and the places that hold the object.

import { unreachable } from "../support/assert.ts";
import { type AnyJsObject, meaningOf } from "./interp-js.ts";
import { describeLocation, type Location, type Slot } from "./interp-memory.ts";
import { describeValue, type Value } from "./interp-value.ts";

export function placeText(at: Location | null, depth = at?.path.length ?? 0): string {
  return at === null ? "a value" : describeLocation({ ...at, path: at.path.slice(0, depth) });
}

export function describe(value: Value): string {
  const meant = meaningOf(value);
  if (typeof meant === "string") return `the text ${JSON.stringify(meant.slice(0, 40))}`;
  if (typeof meant !== "object") return String(meant);
  switch (meant.kind) {
    case "none":
      return "absent";
    case "some":
      return `present: ${describe(meant.value)}`;
    case "enum":
      return `the variant ${meant.variant}`;
    case "union":
      return `the variant "${meant.variant}"`;
    case "seq":
    case "struct":
    case "sum":
      return meant === value ? "another object" : "an object";
    case "newtype":
    case "unit":
    case "unitref":
      return describeValue(meant);
    default:
      return unreachable(meant, "value");
  }
}

/** The object a value stands for, through what has no identity. */
export function objectIn(value: Value): AnyJsObject | null {
  if (typeof value !== "object") return null;
  if (value.kind === "some" || value.kind === "newtype") return objectIn(value.value);
  if (value.kind === "union") return objectIn(value.member);
  return value.kind === "seq" || value.kind === "struct" || value.kind === "sum" ? (value.js ?? null) : null;
}

/** Values that are looked at for one message, and places it names. */
const MOST_VISITED = 20_000;
const MOST_NAMES = 8;

/** The places that hold an object. */
export function namesOf(wanted: AnyJsObject, slots: Iterable<Slot>): readonly string[] {
  const names: string[] = [];
  let visited = 0;
  const open: { readonly text: string; readonly value: Value }[] = [];
  for (const { name, value } of slots) if (value !== undefined) open.push({ text: name, value });
  for (let next = open.shift(); next !== undefined && names.length < MOST_NAMES && visited < MOST_VISITED; next = open.shift()) {
    visited += 1;
    const { text, value } = next;
    if (typeof value !== "object") continue;
    if (value.kind === "some") open.push({ text: `${text}?`, value: value.value });
    if (value.kind === "newtype") open.push({ text, value: value.value });
    if (value.kind === "union") open.push({ text: `${text} as ${value.variant}`, value: value.member });
    if (value.kind === "seq") {
      if (value.js === wanted) names.push(text);
      value.items.slice(0, 100).forEach((item, i) => open.push({ text: `${text}[${i}]`, value: item }));
    }
    if (value.kind === "struct" || value.kind === "sum") {
      if (value.js === wanted) names.push(text);
      for (const [field, part] of value.fields) open.push({ text: `${text}.${field}`, value: part });
    }
  }
  return names;
}
