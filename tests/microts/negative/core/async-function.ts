// Functions declared `async`.
import type { i32 } from "@pocketjs/framework/solid/std";

async function load(): Promise<i32> { // @error MT7090 "async"
  return 1;
}

class Loader {
  async run(): Promise<i32> { // @error MT7090 "async"
    return 1;
  }
}

export function case_declaration(): i32 {
  void load();
  return 2;
}

export function case_method(): i32 {
  void new Loader().run();
  return 2;
}

export function case_arrow(): i32 {
  const local = async (): Promise<i32> => 1; // @error MT7090 "async"
  void local();
  return 2;
}
