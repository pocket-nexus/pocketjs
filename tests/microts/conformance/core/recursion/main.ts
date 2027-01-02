import { imod, type i32, type i64, type u32 } from "@pocketjs/framework/solid/std";

function factorial(n: i32): i32 {
  return n <= 1 ? 1 : n * factorial(n - 1);
}

export function case_factorial(): i32[] {
  return [factorial(0), factorial(1), factorial(5), factorial(12)];
}

function bigFactorial(n: i64): i64 {
  if (n < 2) return 1;
  return n * bigFactorial(n - 1);
}

export function case_factorial_i64(): i64 {
  return bigFactorial(18);
}

function fibonacci(n: i32): i32 {
  if (n < 2) return n;
  return fibonacci(n - 1) + fibonacci(n - 2);
}

export function case_fibonacci(): i32[] {
  const out: i32[] = [];
  for (let i: i32 = 0; i < 12; i++) out.push(fibonacci(i));
  return out;
}

function isEven(n: i32): boolean {
  return n === 0 ? true : isOdd(n - 1);
}

function isOdd(n: i32): boolean {
  return n === 0 ? false : isEven(n - 1);
}

export function case_mutual(): boolean[] {
  return [isEven(10), isEven(7), isOdd(7), isOdd(0)];
}

function gcd(a: u32, b: u32): u32 {
  return b === 0 ? a : gcd(b, imod(a, b));
}

export function case_gcd(): u32 {
  return gcd(3528, 3780);
}

function ackermann(m: i32, n: i32): i32 {
  if (m === 0) return n + 1;
  if (n === 0) return ackermann(m - 1, 1);
  return ackermann(m - 1, ackermann(m, n - 1));
}

export function case_ackermann(): i32 {
  return ackermann(2, 3);
}

function hanoi(count: i32, from: string, to: string, via: string, moves: string[]): void {
  if (count === 0) return;
  hanoi(count - 1, from, via, to, moves);
  moves.push(`${from}${to}`);
  hanoi(count - 1, via, to, from, moves);
}

export function case_hanoi(): string[] {
  const moves: string[] = [];
  hanoi(3, "A", "C", "B", moves);
  return moves;
}

function power(base: i32, exponent: i32): i32 {
  if (exponent === 0) return 1;
  const half = power(base, exponent >> 1);
  return exponent % 2 === 0 ? half * half : half * half * base;
}

export function case_power(): i32[] {
  return [power(2, 10), power(3, 5), power(-2, 3)];
}

function reversed(text: string): string {
  return text === "" ? "" : reversed(text.slice(1)) + text.charAt(0);
}

export function case_string(): string {
  return reversed("recursion");
}

function permutations(prefix: string, rest: string): string[] {
  if (rest.length === 0) return [prefix];
  const out: string[] = [];
  for (let i: i32 = 0; i < rest.length; i++) {
    const others = rest.slice(0, i) + rest.slice(i + 1);
    for (const word of permutations(prefix + rest.charAt(i), others)) out.push(word);
  }
  return out;
}

export function case_permutations(): string[] {
  return permutations("", "abc");
}
