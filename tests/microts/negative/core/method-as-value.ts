// A method is passed as a function, without its object.
import type { i32 } from "@pocketjs/framework/solid/std";

class Scale {
  by(n: i32): i32 {
    return n * 2;
  }
}

export function case_scaled(): i32[] {
  const scale = new Scale();
  const values: i32[] = [1, 2];
  return values.map(scale.by); // @error MT2001 "method"
}
