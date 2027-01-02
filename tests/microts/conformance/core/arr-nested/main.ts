import type { i32 } from "@pocketjs/framework/solid/std";

export function case_read(): i32[] {
  const grid: i32[][] = [
    [1, 2, 3],
    [4, 5, 6],
  ];
  return [grid[0]![2]!, grid[1]![0]!, grid.length, grid[1]!.length];
}

export function case_write(): i32[][] {
  const grid: i32[][] = [
    [0, 0],
    [0, 0],
  ];
  grid[0]![1] = 1;
  grid[1]![0]! += 2;
  return grid;
}

export function case_push_into_row(): i32[][] {
  const rows: i32[][] = [[], []];
  for (let i: i32 = 0; i < 5; i++) rows[i % 2]!.push(i);
  return rows;
}

export function case_build_rows(): string[] {
  const rows: string[][] = [];
  for (let y: i32 = 0; y < 2; y++) {
    const row: string[] = [];
    for (let x: i32 = 0; x < 3; x++) row.push((x + y) % 2 === 0 ? "#" : ".");
    rows.push(row);
  }
  return rows.map((row) => row.join(""));
}

export function case_transpose(): i32[][] {
  const grid: i32[][] = [
    [1, 2, 3],
    [4, 5, 6],
  ];
  const width: i32 = grid[0]!.length;
  const out: i32[][] = [];
  for (let x: i32 = 0; x < width; x++) out.push(grid.map((row) => row[x]!));
  return out;
}

export function case_sum_of_sums(): i32 {
  const grid: i32[][] = [[1], [2, 3], []];
  let total: i32 = 0;
  for (const row of grid) for (const value of row) total += value;
  return total;
}

export function case_replace_row(): i32[][] {
  const grid: i32[][] = [[1], [2]];
  grid[0] = [7, 8, 9];
  return grid;
}

export function case_copy_of_rows(): i32[][] {
  const grid: i32[][] = [[1, 2], [3]];
  const clone = grid.map((row) => [...row]);
  clone[0]![0] = 100;
  return [...grid, ...clone];
}

export function case_immutable_update(): i32[][] {
  const grid: i32[][] = [
    [0, 0],
    [0, 0],
  ];
  const targetX: i32 = 1;
  const targetY: i32 = 0;
  return grid.map((row, y) => row.map((value, x) => (x === targetX && y === targetY ? 9 : value)));
}

export function case_missing_row(): i32 {
  const grid: i32[][] = [[1]];
  const y: i32 = 4;
  return grid[y]?.[0] ?? -1;
}
