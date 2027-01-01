import type { f64, i32 } from "@pocketjs/framework/solid/std";

interface Box {
  w: i32;
  h: i32;
}

function grade(score: i32): string {
  if (score >= 90) {
    return "A";
  } else if (score >= 80) {
    return "B";
  } else if (score >= 70) {
    return "C";
  } else {
    return "F";
  }
}

export function case_else_if_chain(): string[] {
  return [grade(95), grade(90), grade(85), grade(70), grade(3)];
}

export function case_early_return(): string[] {
  const sign = (n: i32): string => {
    if (n < 0) return "negative";
    if (n === 0) return "zero";
    return "positive";
  };
  return [sign(-4), sign(0), sign(4)];
}

export function case_ternary(): i32[] {
  const absolute = (n: i32): i32 => (n < 0 ? -n : n);
  return [absolute(-9), absolute(9)];
}

export function case_nested_ternary(): string[] {
  const size = (n: i32): string => (n < 10 ? "small" : n < 100 ? "medium" : "large");
  return [size(9), size(10), size(100)];
}

export function case_ternary_chooses_object(): i32 {
  const wide = true;
  const box: Box = wide ? { w: 10, h: 2 } : { w: 2, h: 10 };
  const scale: i32 = 3;
  return box.w * scale + box.h;
}

export function case_assign_in_branches(): string {
  let label: string;
  const count: i32 = 2;
  if (count === 1) label = "item";
  else label = "items";
  return `${count} ${label}`;
}

export function case_nested_if(): string[] {
  const place = (x: i32, y: i32): string => {
    if (x >= 0) {
      if (y >= 0) return "upper right";
      return "lower right";
    }
    if (y >= 0) return "upper left";
    return "lower left";
  };
  return [place(1, 1), place(1, -1), place(-1, 1), place(-1, -1)];
}

export function case_dangling_else(): string {
  const a: i32 = 1;
  const b: i32 = 0;
  let out = "none";
  if (a === 1)
    if (b === 1) out = "both";
    else out = "only a";
  return out;
}

export function case_block_scope(): i32[] {
  const x: i32 = 1;
  const seen: i32[] = [x];
  {
    const x: i32 = 2;
    seen.push(x);
    if (x > 1) {
      const x: i32 = 3;
      seen.push(x);
    }
  }
  seen.push(x);
  return seen;
}

export function case_branch_on_float(): string {
  const t: f64 = 0.5;
  if (t < 0.25) return "start";
  else if (t <= 0.75) return "middle";
  return "end";
}
