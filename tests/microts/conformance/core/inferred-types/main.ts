// Locals and results without annotations take the type of the value they are given.
import { f64, i32, type u8 } from "@pocketjs/framework/solid/std";

export function case_integer_literal(): i32 {
  const n = 7;
  let m = n * 2;
  m += 1;
  return m;
}

export function case_float_literal(): f64 {
  const x = 0.5;
  const y = x * 3;
  return y;
}

export function case_from_typed_value(): u8 {
  const byte: u8 = 200;
  const same = byte;
  const sum = same + 55;
  return sum;
}

export function case_object_literal(): string {
  const point = { x: 3, y: 0.5, tag: "p" };
  const moved = { ...point, x: point.x + 1 };
  return `${moved.x} ${moved.y} ${moved.tag}`;
}

export function case_array_literal(): i32 {
  const values = [1, 2, 3];
  const doubled = values.map((value) => value * 2);
  return doubled[2] ?? 0;
}

const scale = (n: i32) => n * 3;
const describe = (n: i32) => ({ n, text: `#${n}` });

export function case_function_results(): string {
  const scaled = scale(4);
  const described = describe(scaled);
  return `${described.text} ${described.n + 1}`;
}

export function case_common_type_of_returns(): string {
  const pick = (flag: boolean) => {
    if (flag) return "yes";
    return "no";
  };
  return pick(true) + pick(false);
}

export function case_mixed_types_with_conversion(): f64 {
  const count = 3;
  const weight = 1.5;
  return weight * f64(count) + f64(i32(weight));
}
