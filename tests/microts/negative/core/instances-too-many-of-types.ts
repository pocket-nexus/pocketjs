// Every level wraps its value in two types, so each function has twice the type arguments of the
// one above it.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Left<T> {
  left: T;
}

interface Right<T> {
  right: T;
}

const level11 = <T>(value: T, n: i32): i32 => n;
const level10 = <T>(value: T, n: i32): i32 => level11<Left<T>>({ left: value }, n) + level11<Right<T>>({ right: value }, n); // @error MT7044 "level11"
const level9 = <T>(value: T, n: i32): i32 => level10<Left<T>>({ left: value }, n) + level10<Right<T>>({ right: value }, n);
const level8 = <T>(value: T, n: i32): i32 => level9<Left<T>>({ left: value }, n) + level9<Right<T>>({ right: value }, n);
const level7 = <T>(value: T, n: i32): i32 => level8<Left<T>>({ left: value }, n) + level8<Right<T>>({ right: value }, n);
const level6 = <T>(value: T, n: i32): i32 => level7<Left<T>>({ left: value }, n) + level7<Right<T>>({ right: value }, n);
const level5 = <T>(value: T, n: i32): i32 => level6<Left<T>>({ left: value }, n) + level6<Right<T>>({ right: value }, n);
const level4 = <T>(value: T, n: i32): i32 => level5<Left<T>>({ left: value }, n) + level5<Right<T>>({ right: value }, n);
const level3 = <T>(value: T, n: i32): i32 => level4<Left<T>>({ left: value }, n) + level4<Right<T>>({ right: value }, n);
const level2 = <T>(value: T, n: i32): i32 => level3<Left<T>>({ left: value }, n) + level3<Right<T>>({ right: value }, n);
const level1 = <T>(value: T, n: i32): i32 => level2<Left<T>>({ left: value }, n) + level2<Right<T>>({ right: value }, n);
const level0 = <T>(value: T, n: i32): i32 => level1<Left<T>>({ left: value }, n) + level1<Right<T>>({ right: value }, n);

export function case_doubled(): i32 {
  return level0("a", 1);
}
