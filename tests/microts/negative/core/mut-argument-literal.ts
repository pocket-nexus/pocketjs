// The callee writes its parameter, and the argument is a new object nobody else can see.
import type { i32 } from "@pocketjs/framework/solid/std";

const bump = (counter: { count: i32 }): void => {
  counter.count += 1;
};

export function case_object_literal(): void {
  bump({ count: 1 }); // @error MT7031
}
