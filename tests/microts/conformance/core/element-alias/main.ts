// A local that names an element of an array names the same object: a write through it is a write to the array.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Unit {
  name: string;
  hp: i32;
  tags: string[];
}

const units = (): Unit[] => [
  { name: "a", hp: 10, tags: [] },
  { name: "b", hp: 20, tags: [] },
];

export function case_for_of_writes_field(): Unit[] {
  const list = units();
  for (const unit of list) unit.hp -= 1;
  return list;
}

export function case_for_of_pushes(): Unit[] {
  const list = units();
  for (const unit of list) unit.tags.push(unit.name);
  return list;
}

export function case_for_each_writes_field(): Unit[] {
  const list = units();
  list.forEach((unit, index) => {
    unit.hp = index;
  });
  return list;
}

export function case_indexed_element(): Unit[] {
  const list = units();
  const second = list[1]!;
  second.hp += 5;
  second.name = "bb";
  return list;
}

export function case_found_element(): Unit[] {
  const list = units();
  const found = list.find((unit) => unit.name === "b");
  if (found !== undefined) found.hp = 0;
  return list;
}

export function case_nested_object(): i32 {
  const outer: { inner: { value: i32 } } = { inner: { value: 1 } };
  const inner = outer.inner;
  inner.value = 8;
  return outer.inner.value;
}

export function case_nested_rows(): i32[][] {
  const grid: i32[][] = [[1], [2]];
  for (const row of grid) row.push(0);
  const first = grid[0]!;
  first[0] = 9;
  return grid;
}

export function case_element_passed_to_function(): Unit[] {
  const heal = (unit: Unit): void => {
    unit.hp += 100;
  };
  const list = units();
  for (const unit of list) heal(unit);
  return list;
}
