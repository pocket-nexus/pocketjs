import type { i32 } from "@pocketjs/framework/solid/std";

interface Group {
  name: string;
  members: { id: i32 }[];
}

export function case_strings(): string {
  const words: string[][] = [["a"], ["b", "c"], []];
  return words.flat().join("-");
}

export function case_objects(): i32[] {
  const groups: Group[] = [
    { name: "x", members: [{ id: 1 }, { id: 2 }] },
    { name: "y", members: [] },
    { name: "z", members: [{ id: 3 }] },
  ];
  return groups
    .map((group) => group.members)
    .flat()
    .map((member) => member.id);
}

export function case_result_is_a_new_array(): i32[][] {
  const rows: i32[][] = [[1], [2]];
  const flat = rows.flat();
  flat.push(3);
  flat[0] = 9;
  return [...rows, flat];
}

export function case_empty(): i32 {
  const none: i32[][] = [];
  return none.flat().length;
}
