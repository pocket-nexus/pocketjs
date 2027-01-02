// A text literal may hold one half of a surrogate pair. Native strings have U+FFFD in its place, so two different halves
// are one text there.
import type { i32 } from "@pocketjs/framework/solid/std";

const text: string = "a😀b";

// @differs: native value "a\ufffdb"
export function case_half_alone(): string {
  return "a\udc00b";
}

export function case_length(): i32[] {
  return ["a\ud800b".length, "\udc00".length, "\ud83d\ude00".length];
}

export function case_pair_written_as_halves(): boolean[] {
  return ["\ud83d\ude00" === "😀", text.includes("\ud83d\ude00")];
}

export function case_compared_with_slice(): boolean[] {
  return [text.slice(1, 2) === "\ud83d", text.slice(0, 1) === "\ud83d", text === "\ud83d"];
}

function kindOf(value: string): i32 {
  switch (value) {
    case "\ud83d":
      return 1;
    case "x":
      return 2;
    case "\ud83e":
      return 3;
    default:
      return 4;
  }
}

export function case_switch(): i32[] {
  return [kindOf(text.slice(1, 2)), kindOf("x"), kindOf("q"), kindOf(text)];
}

// @differs: the two halves of a pair are one text; native value 1
export function case_switch_second_half(): i32 {
  return kindOf("🤀".slice(0, 1));
}

function joinedKindOf(value: string): i32 {
  switch (value) {
    case "\ud83d":
    case "\ud83e":
      return 1;
    default:
      return 2;
  }
}

export function case_switch_joined(): i32[] {
  return [joinedKindOf("🤀".slice(0, 1)), joinedKindOf(text.slice(1, 2)), joinedKindOf("b")];
}

type Half = "\ud83d" | "b";

function half(value: i32): Half {
  return value > 2 ? "\ud83d" : "b";
}

export function case_literal_type(): boolean[] {
  return [half(3) === "\ud83d", half(3) === "b", half(1) === "b"];
}
