// Values and indents for JSON.stringify.

import type { Choices } from "./coll-keys.ts";
import { anyDouble } from "./json-numbers.ts";
import { guestValue } from "./json-row.ts";
import type { Node } from "./json-row.ts";

const TEXTS: readonly [string, ...string[]] = [
  "a", "bc", " ", "\"", "\\", "/", "'", "\u0000", "\u0001", "\u0007", "\b", "\t", "\n", "\u000b", "\f", "\r", "\u000e", "\u0010", "\u001b", "\u001f", "\u007f", "\u0080",
  "\u009f", "\u00ad", "\u00e9", "\u2028", "\u2029", "\ufeff", "\ufffd", "\uffff", "\u65e5", "\u{1f600}", "\u{10ffff}", "</script>",
];

const text = (random: Choices): string => Array.from({ length: random.below(6) }, () => random.pick(TEXTS)).join("");

const NAMES: readonly [string, ...string[]] = ["a", "b", "id", "", "0", "7", "10", "01", "__proto__", "toJSON", "x y", "\"", "\n", "\u{1f600}"];

function node(random: Choices, depth: number, position: "array" | "object" | "root"): Node {
  const form = random.below(depth > 0 ? 14 : 9);
  switch (form) {
    case 0: return position === "root" ? { kind: "null" } : { kind: "undefined" };
    case 1: return { kind: "null" };
    case 2: return { kind: "boolean", value: random.chance(50) };
    case 3: return { kind: "f64", value: random.pick([0, -0, 1, -1, 0.1, 1e21, 1e-7, 123456789012345680000, NaN, Infinity, -Infinity, 2147483647, 2147483648, -2147483648, -2147483649, 0.5, 5e-324]) };
    case 4: return { kind: "f64", value: anyDouble(random) };
    case 5: return { kind: "f32", value: Math.fround(random.pick([0.1, -0, 16777216, 1e-45, 3.4028234e38, 1 / 3, NaN, Infinity, random.below(1e6) / 1000])) };
    case 6: return { kind: "int", value: random.pick([0, 1, -1, 2147483647, -2147483648, 4294967295, 2 ** 53, -(2 ** 53), random.below(100000)]) };
    case 7: case 8: return { kind: "text", value: text(random) };
    case 9: case 10: return { kind: "array", items: Array.from({ length: random.below(4) }, () => node(random, depth - 1, "array")) };
    default: {
      const members = new Map<string, Node>();
      for (let count = random.below(5); count > 0; count--) members.set(random.chance(80) ? random.pick(NAMES) : text(random), node(random, depth - 1, "object"));
      const plain: Node = { kind: "object", members: [...members] };
      // The guest decides the order: names that are array indices come first.
      return { kind: "object", members: Object.keys(guestValue(plain) ?? {}).flatMap((name) => {
        const value = members.get(name);
        return value === undefined ? [] : [[name, value]] as const;
      }) };
    }
  }
}

export const stringifyValue = (random: Choices): Node => node(random, random.below(6), "root");

/** The third argument of JSON.stringify; the empty text stands for its absence. */
export function indent(random: Choices): number | string {
  switch (random.below(5)) {
    case 0: case 1: return "";
    case 2: return random.pick([1, 2, 4, 0, -1, 9, 10, 11, 100, 1.9, 0.9, -0, 10.5, NaN, Infinity, -Infinity, 4294967298]);
    case 3: return random.pick(["\t", "  ", "--", "0123456789", "0123456789ab", "\u{1f600}", "12345678\u{1f600}x", "123456789\u{1f600}", "1234567890\u{1f600}", "\u00e9\n\"", "{[,"]);
    default: return Array.from({ length: random.below(14) }, () => random.pick(TEXTS)).join("");
  }
}
