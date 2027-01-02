// A variable gets the type the checker believes the field to have.
import type { i32 } from "@pocketjs/framework/solid/std";

type Shape = { kind: "circle"; r: i32 } | { kind: "square"; side: i32 };

class Canvas {
  shape: Shape = { kind: "circle", r: 1 };

  swap(): void {
    this.shape = { kind: "square", side: 2 };
  }

  radius(): i32 {
    if (this.shape.kind !== "circle") return 0;
    this.swap();
    const shape: Shape = this.shape;
    return shape.r; // @error MT7033
  }
}

export function case_radius(): i32 {
  return new Canvas().radius();
}
