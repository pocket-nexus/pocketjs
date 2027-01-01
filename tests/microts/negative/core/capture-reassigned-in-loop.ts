// The variable of a while loop is one binding for all rounds, unlike that of a for statement.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_one_binding_for_all_rounds(): i32[] {
  const readers: (() => i32)[] = [];
  let i: i32 = 0;
  while (i < 3) {
    readers.push(() => i); // @error MT7010
    i++;
  }
  return readers.map((read) => read());
}
