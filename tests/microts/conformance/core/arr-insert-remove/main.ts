import { clear, insert, pop, push, removeAt, truncate, type i32 } from "@pocketjs/framework/solid/std";

export function case_insert(): i32[] {
  const values: i32[] = [1, 3];
  insert(values, 1, 2);
  insert(values, 0, 0);
  insert(values, values.length, 4);
  return values;
}

export function case_insert_clamps_the_index(): i32[] {
  const values: i32[] = [5];
  insert(values, -3, 1);
  insert(values, 100, 9);
  return values;
}

export function case_remove_at(): i32[] {
  const values: i32[] = [10, 20, 30];
  const removed: i32 = removeAt(values, 1);
  return [removed, ...values];
}

// @differs: the guest gives the default value of the type; native trap
export function case_remove_at_outside(): i32[] {
  const values: i32[] = [10, 20];
  const removed: i32 = removeAt(values, 7);
  return [removed, ...values];
}

export function case_clear(): i32 {
  const values: i32[] = [1, 2, 3];
  clear(values);
  return values.length;
}

export function case_clear_then_push(): i32[] {
  const values: i32[] = [1, 2, 3];
  clear(values);
  values.push(4);
  return values;
}

export function case_truncate(): i32[][] {
  const cut = (length: i32): i32[] => {
    const values: i32[] = [1, 2, 3];
    truncate(values, length);
    return values;
  };
  return [cut(2), cut(0), cut(5), cut(-1)];
}

export function case_std_push_pop(): i32[] {
  const values: i32[] = [];
  push(values, 1);
  push(values, 2);
  const last: i32 = pop(values);
  return [last, values.length];
}

export function case_strings(): string[] {
  const words: string[] = ["a", "c"];
  insert(words, 1, "b");
  const first: string = removeAt(words, 0);
  words.push(first);
  return words;
}

export function case_insert_sorted(): i32[] {
  const sorted: i32[] = [];
  for (const value of [5, 1, 4, 2, 3]) {
    let at: i32 = 0;
    while (at < sorted.length && sorted[at]! < value) at++;
    insert(sorted, at, value);
  }
  return sorted;
}
