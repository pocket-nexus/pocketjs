import { idiv, type i32 } from "@pocketjs/framework/solid/std";

interface Cell {
  x: i32;
  y: i32;
  alive: boolean;
}

export function case_objects(): Cell[] {
  const width: i32 = 2;
  return Array.from({ length: 4 }, (_, index) => ({ x: index % width, y: idiv(index, width), alive: index === 3 }));
}

export function case_elements_are_separate(): Cell[] {
  const cells: Cell[] = Array.from({ length: 2 }, (_, index) => ({ x: index, y: 0, alive: false }));
  cells[1]!.alive = true;
  return cells;
}

export function case_length_of_another_array(): string[] {
  const names: string[] = ["a", "b"];
  return Array.from({ length: names.length }, (_, index) => `${index}${names[index] ?? ""}`);
}

export function case_calls_in_order(): i32[] {
  let calls: i32 = 0;
  return Array.from({ length: 3 }, () => {
    calls += 1;
    return calls * calls;
  });
}

export function case_named_length(): i32[] {
  const length: i32 = 3;
  return Array.from({ length }, (_, index) => length - index);
}
