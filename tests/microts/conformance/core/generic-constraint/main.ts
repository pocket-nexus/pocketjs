// A value of a type parameter is passed and stored as a value of its constraint.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Named {
  name: string;
}

interface Item {
  name: string;
  count: i32;
}

const describe = (named: Named): string => `<${named.name}>`;

const describeAll = <T extends Named>(list: readonly T[]): string => {
  let text = "";
  for (const item of list) text += describe(item);
  return text;
};

const nameOf = <T extends Named>(item: T): Named => item;

const double = <T extends i32>(value: T): i32 => {
  const wide: i32 = value;
  return wide * 2;
};

const shout = <T extends string>(value: T): string => {
  const text: string = value;
  return text.toUpperCase();
};

export function case_objects(): string {
  const items: Item[] = [
    { name: "a", count: 1 },
    { name: "b", count: 2 },
  ];
  return describeAll(items);
}

export function case_result(): string {
  const item: Item = { name: "c", count: 3 };
  return nameOf(item).name;
}

export function case_number(): i32 {
  return double(21);
}

export function case_text(): string {
  return shout("on") + shout("off");
}
