// The number types of positions: rounding functions where an integer is asked for, and
// choices between literals of which one has a fraction.
import type { f64, i32, u8 } from "@pocketjs/framework/solid/std";

interface Cell {
  column: i32;
}

const plusOne = (n: i32): i32 => n + 1;

export function case_rounding_to_an_integer(): string {
  const x: f64 = 7.6;
  const floor: i32 = Math.floor(x);
  const round: u8 = Math.round(x);
  const trunc: i32 | undefined = Math.trunc(-x);
  const up = (): i32 => Math.ceil(x);
  const cell: Cell = { column: Math.floor(x / 2) };
  let later: i32 = 0;
  later = x > 1 ? Math.floor(x * 2) : 0;
  return `${floor} ${round} ${trunc} ${up()} ${cell.column} ${later} ${plusOne(Math.round(x))}`;
}

export function case_rounding_to_a_position(): string {
  const n: i32 = 5;
  const xs: i32[] = [10, 20, 30];
  const middle = xs[Math.floor(n / 2)];
  xs[Math.floor(n / 4)] = 7;
  xs.push(Math.floor(2.5));
  return `${middle} ${xs.join()} ${"abcdef".slice(Math.ceil(n / 2))} ${xs.at(Math.floor(-1.5))}`;
}

export function case_rounding_without_a_position(): string {
  const x: f64 = 7.6;
  const whole = Math.floor(x);
  return `${whole + 0.5} ${whole / 2} ${Math.floor(x) * 0.25}`;
}

export function case_choices_between_literals(): string {
  const yes = plusOne(0) === 1;
  const half = yes ? 1 : 0.5;
  const nested = yes ? (yes ? 1 : 2) : 2.5;
  const right = 1 + (yes ? 0.5 : 1);
  const left = (yes ? 1 : 0.5) / 4;
  const same = 1 === (yes ? 0.5 : 1);
  return `${half / 2} ${nested / 4} ${right} ${left} ${same} ${Math.max(1, 0.5) / 2} ${Math.min(1, yes ? 2.5 : 3, 4)}`;
}
