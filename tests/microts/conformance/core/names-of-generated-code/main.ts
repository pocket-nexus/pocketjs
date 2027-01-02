// Names with a meaning in Rust, in its standard library or in the generated file, used for functions, types, fields,
// parameters and variables.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Vec {
  len: i32;
  ref: string;
}

interface Option {
  some: i32;
  none: boolean;
}

interface Box {
  value: Vec;
}

interface App {
  host: i32;
}

const app: App = { host: 1 };
const Some: i32 = 7;
const None: i32 = 8;

function vec(vec: i32): i32[] {
  return [vec, vec + 1];
}

function format(value: i32): string {
  return `<${value}>`;
}

function panic(reason: string): string {
  return `${reason}!`;
}

function box(value: Vec): Box {
  return { value };
}

function host(): i32 {
  app.host += 1;
  return app.host;
}

function drop(value: i32): i32 {
  return value - 1;
}

let calls: i32 = 1;

function main(): i32 {
  calls += 1;
  return calls;
}

export function case_function_named_as_module(): i32 {
  return main() * 10 + main();
}

export function case_function_named_as_macro(): string {
  return `${vec(6).join()} ${format(3)} ${panic("no")}`;
}

export function case_variable_named_as_macro(): i32[] {
  const vec: i32 = 4;
  const items: i32[] = [vec, vec + 1];
  items.push(vec);
  return items;
}

export function case_array_beside_variable(): string {
  const vec = "v";
  const format = [vec, "w"];
  const panic = format.length;
  const matches = panic > 1;
  const assert = !matches;
  return `${vec} ${format.join("")} ${panic} ${matches} ${assert}`;
}

export function case_types(): string {
  const boxed: Box = box({ len: 2, ref: "r" });
  const option: Option = { some: boxed.value.len, none: false };
  return `${boxed.value.ref} ${option.some} ${option.none} ${Some} ${None}`;
}

export function case_keywords(): i32 {
  const fn: i32 = 1;
  const impl: i32 = 2;
  const mod: i32 = 3;
  let mut: i32 = 4;
  const ref: i32 = 5;
  const self: i32 = 6;
  const crate: i32 = 7;
  const match: i32 = 8;
  const loop: i32 = 9;
  const move: i32 = 10;
  const use: i32 = 11;
  const where: i32 = 12;
  const dyn: i32 = 13;
  const trait: i32 = 14;
  const unsafe: i32 = 15;
  const pub: i32 = 16;
  const struct: i32 = 17;
  const gen: i32 = 18;
  const abstract: i32 = 19;
  const union: i32 = 20;
  mut += fn + impl + mod + ref + self + crate + match + loop + move + use;
  return mut + where + dyn + trait + unsafe + pub + struct + gen + abstract + union;
}

export function case_modules(): string {
  const microts: i32 = 1;
  const core: i32 = 2;
  const alloc: i32 = 3;
  const std: i32 = 4;
  const main: i32 = host();
  const text: string = "t".repeat(microts);
  const seq = vec(core).slice(0, 1);
  return `${microts} ${core} ${alloc} ${std} ${main} ${text} ${seq.join()} ${drop(main)}`;
}

export function case_string_type(): string {
  const String_ = "s";
  const str = String_ + "t";
  const i32_ = 5 as i32;
  const clone = (value: string): string => value + str;
  const take = [clone("a"), clone("b")];
  return `${take.join()} ${i32_}`;
}
