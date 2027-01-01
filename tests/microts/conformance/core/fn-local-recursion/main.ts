import type { i32 } from "@pocketjs/framework/solid/std";

export function case_function_expression(): i32 {
  const factorial = (n: i32): i32 => (n <= 1 ? 1 : n * factorial(n - 1));
  return factorial(6);
}

export function case_function_declaration(): i32 {
  function depth(n: i32): i32 {
    return n < 1 ? 0 : 1 + depth(n >> 1);
  }
  return depth(100);
}

export function case_mutual(): boolean[] {
  const even = (n: i32): boolean => (n === 0 ? true : odd(n - 1));
  const odd = (n: i32): boolean => (n === 0 ? false : even(n - 1));
  return [even(4), even(5), odd(5)];
}

export function case_reads_a_capture(): i32[] {
  const values: i32[] = [3, 1, 2];
  const sumFrom = (index: i32): i32 => (index >= values.length ? 0 : values[index]! + sumFrom(index + 1));
  return [sumFrom(0), sumFrom(1), sumFrom(3)];
}

export function case_writes_a_capture(): string[] {
  const out: string[] = [];
  const visit = (prefix: string, depth: i32): void => {
    if (depth === 0) {
      out.push(prefix);
      return;
    }
    visit(`${prefix}0`, depth - 1);
    visit(`${prefix}1`, depth - 1);
  };
  visit("", 2);
  return out;
}

export function case_counts_calls(): i32[] {
  let calls: i32 = 0;
  const fibonacci = (n: i32): i32 => {
    calls += 1;
    return n < 2 ? n : fibonacci(n - 1) + fibonacci(n - 2);
  };
  return [fibonacci(7), calls];
}

export function case_memo_table(): i32[] {
  const memo: i32[] = [0, 1];
  const fibonacci = (n: i32): i32 => {
    const known = memo[n];
    if (known !== undefined) return known;
    const value = fibonacci(n - 1) + fibonacci(n - 2);
    memo[n] = value;
    return value;
  };
  return [fibonacci(30), memo.length];
}

export function case_flood_fill(): string[] {
  const rows: string[][] = ["..#.", ".##.", "#..."].map((row) => row.split(""));
  const fill = (x: i32, y: i32): void => {
    if (rows[y]?.[x] !== ".") return;
    rows[y]![x] = "o";
    fill(x + 1, y);
    fill(x - 1, y);
    fill(x, y + 1);
    fill(x, y - 1);
  };
  fill(3, 0);
  return rows.map((row) => row.join(""));
}
