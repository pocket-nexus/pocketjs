// An array is written after it was stored in an object, and a function reads it there.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Group {
  list: i32[];
}

const sum = (group: Group): i32 => {
  let total: i32 = 0;
  for (const x of group.list) total += x;
  return total;
};
const size = (group: Group): i32 => group.list.length;

export function case_elements(): i32 {
  const list: i32[] = [7];
  const group: Group = { list };
  list[0] = 1; // @error MT7030 "`group.list`"
  return sum(group);
}

export function case_length(): i32 {
  const list: i32[] = [];
  const group: Group = { list };
  list[0] = 1; // @error MT7030 "`group.list`"
  return size(group);
}
