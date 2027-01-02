// A place was tested, a call wrote it, and `?.`, `??` or a comparison tests it again. The checker still has
// the type of the first test.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Item {
  n: i32;
  next: { n: i32 } | undefined;
}

class Holder {
  item: Item | undefined = { n: 1, next: undefined };

  clear(): void {
    this.item = undefined;
  }

  chained(): i32 {
    if (this.item !== undefined) {
      this.clear();
      return this.item?.n ?? -1;
    }
    return 0;
  }

  coalesced(): i32 {
    if (this.item !== undefined) {
      this.clear();
      return (this.item ?? { n: 7, next: undefined }).n;
    }
    return 0;
  }

  compared(): i32 {
    if (this.item !== undefined) {
      this.clear();
      if (this.item !== undefined) return this.item.n;
      return -2;
    }
    return 0;
  }

  below(): i32 {
    if (this.item !== undefined) {
      this.clear();
      return this.item?.next?.n ?? -3;
    }
    return 0;
  }

  // Nothing writes the place: the chain has the type without `undefined`.
  kept(): i32 {
    if (this.item !== undefined) {
      const n: i32 = this.item?.n;
      return n;
    }
    return 0;
  }
}

export function case_chained(): i32 {
  return new Holder().chained();
}

export function case_coalesced(): i32 {
  return new Holder().coalesced();
}

export function case_compared(): i32 {
  return new Holder().compared();
}

export function case_two_chains(): i32 {
  return new Holder().below();
}

export function case_not_written(): i32 {
  return new Holder().kept();
}

type Shape = { kind: "a"; n: i32 } | { kind: "b"; s: i32 };
let shape: Shape | undefined = { kind: "a", n: 4 };
const drop = (): void => {
  shape = undefined;
};

export function case_member_not_written(): i32 {
  if (shape !== undefined && shape.kind === "a") return shape?.n ?? 0;
  return 1;
}

export function case_tag_after_write(): i32 {
  if (shape !== undefined) {
    drop();
    return shape?.kind === "a" ? 1 : 2;
  }
  return 3;
}
