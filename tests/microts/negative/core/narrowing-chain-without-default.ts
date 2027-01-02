// The checker gives `?.` the type without `undefined` after a test, and a call wrote the place.
import type { i32 } from "@pocketjs/framework/solid/std";

class Holder {
  item: { n: i32 } | undefined = { n: 1 };

  clear(): void {
    this.item = undefined;
  }

  read(): i32 {
    if (this.item !== undefined) {
      this.clear();
      const n: i32 = this.item?.n; // @error MT7033 "this.item"
      return n;
    }
    return 0;
  }
}

export function case_field(): i32 {
  return new Holder().read();
}

type Shape = { kind: "a"; n: i32 } | { kind: "b"; s: i32 };
let shape: Shape | undefined = { kind: "a", n: 4 };
const turn = (): void => {
  shape = { kind: "b", s: 9 };
};

// The chain tests that the value is present, and not which member it is.
export function case_member(): i32 {
  if (shape !== undefined && shape.kind === "a") {
    turn();
    return shape?.n ?? 0; // @error MT7033 "shape"
  }
  return 1;
}
