// Two members of a union have the same tag.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Ready {
  kind: "ready";
  value: i32;
}

interface Loaded {
  kind: "ready";
  size: i32;
}

interface Empty {
  kind: "empty";
}

const isEmpty = (state: Ready | Loaded | Empty): boolean => state.kind === "empty"; // @error MT1036

export function case_empty(): boolean {
  return isEmpty({ kind: "empty" });
}
