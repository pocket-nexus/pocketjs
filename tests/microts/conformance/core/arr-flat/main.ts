import type { i32 } from "@pocketjs/framework/solid/std";

export function case_flat(): i32[] {
  const rows: i32[][] = [[1, 2], [], [3]];
  return rows.flat();
}

export function case_flat_removes_one_level(): i32[][] {
  const deep: i32[][][] = [[[1], [2, 3]], [[4]]];
  return deep.flat();
}

export function case_flat_map(): i32[] {
  const values: i32[] = [1, 2, 3];
  return values.flatMap((value) => [value, value * 10]);
}

export function case_flat_map_variable_length(): string[] {
  const counts: i32[] = [0, 2, 1];
  return counts.flatMap((count, index) => {
    const out: string[] = [];
    for (let i: i32 = 0; i < count; i++) out.push(`${index}.${i}`);
    return out;
  });
}

export function case_flat_map_as_filter(): i32[] {
  const values: i32[] = [1, -2, 3];
  const none: i32[] = [];
  return values.flatMap((value) => (value > 0 ? [value] : none));
}

export function case_flat_map_split(): string[] {
  const lines: string[] = ["a b", "c"];
  return lines.flatMap((line) => line.split(" "));
}

export function case_flat_map_of_empty(): i32 {
  const none: i32[] = [];
  return none.flatMap((value) => [value, value]).length;
}
