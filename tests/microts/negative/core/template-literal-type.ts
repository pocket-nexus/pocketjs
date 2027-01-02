// The type of a parameter is a pattern of texts.
import type { i32 } from "@pocketjs/framework/solid/std";

const size = (id: `id-${string}`): i32 => id.length; // @error MT1040

export function case_size(): i32 {
  return size("id-4");
}
