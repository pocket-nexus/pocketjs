// `as` names a member of an enumeration that the value is not.
import type { i32 } from "@pocketjs/framework/solid/std";

type Digit = 0 | 1 | 2;
type Word = "on" | "off";

// @native-only: the guest does not test an assertion; native trap
export function case_number(): Digit {
  const d = (n: i32): Digit => n as Digit;
  return d(7);
}

// @native-only: the guest does not test an assertion; native trap
export function case_text(): Word {
  const w = (s: string): Word => s as Word;
  return w("x");
}
