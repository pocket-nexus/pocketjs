// A generic parameter keeps the whole type of the argument, so the callee can write it.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Named {
  name: string;
}

interface Sprite extends Named {
  count: i32;
  frame: i32;
}

const sprite = (): Sprite => ({ name: "hero", count: 1, frame: 3 });

function rename<T extends Named>(thing: T, name: string): void {
  thing.name = name;
}

function bump<T extends { count: i32 }>(counter: T): i32 {
  counter.count += 1;
  return counter.count;
}

export function case_string_field(): Sprite {
  const hero = sprite();
  rename(hero, "villain");
  return hero;
}

export function case_number_field(): Sprite {
  const hero = sprite();
  hero.frame = bump(hero) * 10 + bump(hero);
  return hero;
}

export function case_two_shapes(): string {
  const score: { count: i32; label: string } = { count: 8, label: "s" };
  const plain: { count: i32 } = { count: 0 };
  bump(score);
  bump(plain);
  return `${score.label}${score.count} ${plain.count}`;
}

export function case_element(): Sprite[] {
  const all: Sprite[] = [sprite(), sprite()];
  bump(all[1]!);
  for (const one of all) rename(one, `${one.name}${one.count}`);
  return all;
}

function bumpAll<T extends { count: i32 }>(counters: T[]): void {
  for (const counter of counters) bump(counter);
}

export function case_array(): Sprite[] {
  const all: Sprite[] = [sprite(), sprite()];
  bumpAll(all);
  return all;
}
