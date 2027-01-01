import { idiv, imod, type i32, type i64, type u32 } from "@pocketjs/framework/solid/std";

function gcd(a: i32, b: i32): i32 {
  let x: i32 = a;
  let y: i32 = b;
  while (y !== 0) {
    const rest: i32 = imod(x, y);
    x = y;
    y = rest;
  }
  return x;
}

export function case_gcd(): i32[] {
  return [gcd(48, 36), gcd(17, 5), gcd(0, 9), gcd(1071, 462)];
}

function isPrime(n: i32): boolean {
  if (n < 2) return false;
  for (let d: i32 = 2; d * d <= n; d++) {
    if (n % d === 0) return false;
  }
  return true;
}

export function case_primes(): i32[] {
  const found: i32[] = [];
  for (let n: i32 = 0; n < 50; n++) if (isPrime(n)) found.push(n);
  return found;
}

function collatz(start: i32): i32 {
  let n: i32 = start;
  let steps: i32 = 0;
  while (n !== 1) {
    n = n % 2 === 0 ? idiv(n, 2) : 3 * n + 1;
    steps++;
  }
  return steps;
}

export function case_collatz(): i32[] {
  return [collatz(1), collatz(6), collatz(27)];
}

export function case_digit_sum(): i32 {
  let n: i32 = 987654321;
  let sum: i32 = 0;
  while (n > 0) {
    sum += n % 10;
    n = idiv(n, 10);
  }
  return sum;
}

export function case_integer_square_root(): i32[] {
  const isqrt = (n: i32): i32 => {
    let low: i32 = 0;
    let high: i32 = 46340;
    while (low < high) {
      const middle: i32 = (low + high + 1) >> 1;
      if (middle * middle <= n) low = middle;
      else high = middle - 1;
    }
    return low;
  };
  return [isqrt(0), isqrt(1), isqrt(99), isqrt(100), isqrt(2147483647)];
}

export function case_modular_power(): i64 {
  const modulus: i64 = 1000007;
  let base: i64 = 7;
  let exponent: i32 = 1000;
  let result: i64 = 1;
  while (exponent > 0) {
    if ((exponent & 1) === 1) result = imod(result * base, modulus);
    base = imod(base * base, modulus);
    exponent >>= 1;
  }
  return result;
}

export function case_population_count(): i32[] {
  const count = (value: u32): i32 => {
    let bits: u32 = value;
    let ones: i32 = 0;
    while (bits !== 0) {
      if (bits % 2 === 1) ones++;
      bits >>>= 1;
    }
    return ones;
  };
  return [count(0), count(255), count(4294967295), count(2147483649)];
}

export function case_triangular_sums(): i32[] {
  const sums: i32[] = [];
  let sum: i32 = 0;
  for (let i: i32 = 1; i <= 6; i++) {
    sum += i;
    sums.push(sum);
  }
  return sums;
}
