import { copy, equals, type i32 } from "@pocketjs/framework/solid/std";

interface Save {
  level: i32;
  items: string[];
  spot: { x: i32; y: i32 };
}

const sample = (): Save => ({ level: 1, items: ["key"], spot: { x: 2, y: 3 } });

export function case_equal_to_source(): boolean {
  const save = sample();
  return equals(save, copy(save));
}

export function case_object_is_independent(): Save[] {
  const save = sample();
  const backup = copy(save);
  save.level = 2;
  save.items.push("lamp");
  save.spot.x = 50;
  return [save, backup];
}

export function case_copy_is_independent(): Save[] {
  const save = sample();
  const draft = copy(save);
  draft.items[0] = "coin";
  draft.spot = { x: 0, y: 0 };
  return [save, draft];
}

export function case_array(): i32[][] {
  const values: i32[] = [1, 2];
  const snapshot = copy(values);
  values.push(3);
  return [values, snapshot];
}

export function case_nested_array(): i32[][][] {
  const grid: i32[][] = [[1], [2]];
  const snapshot = copy(grid);
  grid[0]![0] = 9;
  return [grid, snapshot];
}

export function case_undo_history(): i32[][] {
  const history: i32[][] = [];
  const current: i32[] = [];
  for (let i: i32 = 0; i < 3; i++) {
    history.push(copy(current));
    current.push(i);
  }
  return [...history, current];
}

export function case_scalar_assignment_copies(): i32[] {
  let a: i32 = 1;
  const b = a;
  a += 1;
  return [a, b];
}

export function case_two_reads_of_an_unchanged_object(): Save[] {
  const save = sample();
  const other = save;
  return [save, other];
}
