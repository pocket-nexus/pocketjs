// The checker keeps the type of a field across a call that assigns the field.
import type { i32 } from "@pocketjs/framework/solid/std";

type Shape = { kind: "circle"; r: i32 } | { kind: "square"; side: i32 };

class Canvas {
  shape: Shape = { kind: "circle", r: 1 };

  swap(): void {
    this.shape = { kind: "square", side: 2 };
  }

  radius(): i32 {
    if (this.shape.kind === "circle") {
      this.swap();
      return this.shape.r; // @error MT7033
    }
    return 0;
  }
}

export function case_radius(): i32 {
  return new Canvas().radius();
}
