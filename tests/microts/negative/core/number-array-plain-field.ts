// An object with a field of a plain number array is stored where the field holds integers.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Samples {
  values: number[];
}

interface Counts {
  values: i32[];
}

export function case_first(): i32 {
  const samples: Samples = { values: [0.5] };
  const counts: Counts = { values: samples.values }; // @error MT2007
  return counts.values[0] ?? 0;
}
