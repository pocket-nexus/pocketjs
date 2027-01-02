// Every level calls the next one with two functions that call the one it was given, so each
// function has twice the instances of the one above it.
import type { i32 } from "@pocketjs/framework/solid/std";

type Get = () => i32;

const level11 = (get: Get): i32 => get();
const level10 = (get: Get): i32 => level11(() => get() + 1) + level11(() => get() + 2); // @error MT7044 "level11"
const level9 = (get: Get): i32 => level10(() => get() + 1) + level10(() => get() + 2);
const level8 = (get: Get): i32 => level9(() => get() + 1) + level9(() => get() + 2);
const level7 = (get: Get): i32 => level8(() => get() + 1) + level8(() => get() + 2);
const level6 = (get: Get): i32 => level7(() => get() + 1) + level7(() => get() + 2);
const level5 = (get: Get): i32 => level6(() => get() + 1) + level6(() => get() + 2);
const level4 = (get: Get): i32 => level5(() => get() + 1) + level5(() => get() + 2);
const level3 = (get: Get): i32 => level4(() => get() + 1) + level4(() => get() + 2);
const level2 = (get: Get): i32 => level3(() => get() + 1) + level3(() => get() + 2);
const level1 = (get: Get): i32 => level2(() => get() + 1) + level2(() => get() + 2);
const level0 = (get: Get): i32 => level1(() => get() + 1) + level1(() => get() + 2);

export function case_doubled(): i32 {
  return level0(() => 1);
}
