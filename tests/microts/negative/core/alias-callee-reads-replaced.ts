// A function names an object of the module twice, as its argument and by its name, and
// replaces a part under one of them that it uses under the other.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Item {
  n: i32;
}

interface Group {
  items: Item[];
}

const group: Group = { items: [{ n: 1 }, { n: 2 }] };

function emptyAndSum(other: Group): i32 {
  let sum: i32 = 0;
  for (const { n } of group.items) {
    other.items = [];
    sum += n;
  }
  return sum;
}

export function case_both_names(): i32 {
  return emptyAndSum(group); // @error MT7030 "group.items"
}

class Slot {
  value: Item = { n: 1 };

  take(): i32 {
    const held = slot.value;
    this.value = { n: 9 };
    return held.n;
  }
}

const slot = new Slot();

export function case_receiver(): i32 {
  return slot.take(); // @error MT7030 "slot.value"
}
