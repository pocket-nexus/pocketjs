// Names of function expressions, defaults that are absent, and generic functions whose
// constraint has numbers.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

const factorial = function self(n: i32): i32 {
  return n <= 1 ? 1 : n * self(n - 1);
};

export function case_named_function_expression(): string {
  const down = function again(n: i32): string {
    return n === 0 ? "." : `${n}${again(n - 1)}`;
  };
  return `${factorial(5)} ${down(3)}`;
}

function described(name: string, size: i32 | undefined = undefined, unit: string | undefined = "px"): string {
  return size === undefined ? `${name}-${unit}` : `${name}:${size}${unit}`;
}

export function case_default_that_is_absent(): string {
  return `${described("a")} ${described("b", 2)} ${described("c", undefined, undefined)}`;
}

function total<T extends { weight: f64 }>(xs: readonly T[]): f64 {
  let sum = 0.0;
  for (const x of xs) sum += x.weight;
  return sum;
}

function larger<T extends f64>(a: T, b: T, first: boolean): T {
  return first ? a : b;
}

export function case_numbers_of_a_constraint(): string {
  return `${total([{ weight: 1 }, { weight: 2 }]) / 2} ${larger(1, 2, true) / 4}`;
}
