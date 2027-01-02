import type { i32 } from "@pocketjs/framework/solid/std";

export function case_function_declarations(): boolean[] {
  function even(n: i32): boolean {
    return n === 0 || odd(n - 1);
  }
  function odd(n: i32): boolean {
    return n !== 0 && even(n - 1);
  }
  return [even(10), odd(10), odd(3)];
}

export function case_shared_position(): i32[] {
  const text = "[1,[2,3],[]]";
  const values: i32[] = [];
  let at: i32 = 0;
  const list = (depth: i32): void => {
    at++;
    while (text.charAt(at) !== "]") {
      if (text.charAt(at) === ",") at++;
      else item(depth);
    }
    at++;
  };
  const item = (depth: i32): void => {
    if (text.charAt(at) === "[") {
      list(depth + 1);
      return;
    }
    values.push((text.charCodeAt(at) - 48) * 10 + depth);
    at++;
  };
  list(0);
  return [...values, at];
}

export function case_three_functions(): string {
  const a = (n: i32): string => (n <= 0 ? "." : `a${b(n - 1)}`);
  const b = (n: i32): string => (n <= 0 ? "." : `b${c(n - 1)}`);
  const c = (n: i32): string => (n <= 0 ? "." : `c${a(n - 1)}`);
  return a(5);
}

export function case_captures_a_parameter(): i32[] {
  const walk = (limit: i32): i32 => {
    const up = (n: i32): i32 => (n >= limit ? n : down(n + 3));
    const down = (n: i32): i32 => up(n - 1);
    return up(0);
  };
  return [walk(5), walk(0), walk(8)];
}
