// An `async` function is stored, and the stored value is called.
import type { i32 } from "@pocketjs/framework/solid/std";

const loaders: (() => Promise<i32>)[] = [];
loaders.push(async () => 1);

export function case_stored(): i32 {
  void loaders[0]!(); // @error MT7090 "async"
  return 2;
}
