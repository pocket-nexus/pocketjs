// A function returns an element or a field of a module-level variable: the result is the object in
// the module.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Entry {
  key: string;
  hits: i32;
}

export const entries: Entry[] = [];
export let settings: { audio: { volume: i32; muted: boolean }; level: i32 } = { audio: { volume: 5, muted: false }, level: 1 };
export const probes = ["entries", "settings"];

function entry(key: string): Entry {
  const index: i32 = entries.findIndex((one) => one.key === key);
  if (index >= 0) return entries[index]!;
  entries.push({ key, hits: 0 });
  return entries[entries.length - 1]!;
}

export function case_created(): void {
  entry("a").hits += 1;
  entry("b").hits += 10;
}

export function case_found_again(): i32 {
  entry("a").hits += 1;
  return entry("a").hits;
}

export function case_under_a_name(): i32[] {
  const b = entry("b");
  b.hits *= 2;
  entries[1]!.hits += 1;
  return [b.hits, entries[1]!.hits];
}

function existing(key: string): Entry | undefined {
  return entries.find((one) => one.key === key);
}

export function case_optional(): i32 {
  const a = existing("a");
  if (a !== undefined) a.hits = 100;
  const z = existing("z");
  if (z !== undefined) z.hits = 200;
  return entries.length;
}

const audio = (): { volume: i32; muted: boolean } => settings.audio;

export function case_field(): i32 {
  audio().volume = 9;
  const same = audio();
  same.muted = true;
  return settings.audio.volume;
}

export function case_field_of_the_new_object(): i32 {
  settings = { audio: { volume: 1, muted: false }, level: 2 };
  audio().volume += 1;
  return settings.audio.volume;
}

function bump(target: Entry): void {
  target.hits += 1;
}

export function case_result_as_argument(): i32[] {
  bump(entry("a"));
  bump(entry("b"));
  bump(entry("a"));
  return entries.map(({ hits }) => hits);
}
