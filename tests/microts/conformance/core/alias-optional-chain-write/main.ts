// A write below `?.` reaches the object in its place; nothing happens when the object is absent.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Item {
  name: string;
  tags: string[];
  inner?: Item;
}

const items = (): Item[] => [
  { name: "a", tags: [] },
  { name: "b", tags: ["t"], inner: { name: "c", tags: [] } },
];

export function case_element(): string[][] {
  const list = items();
  list[0]?.tags.push("x");
  list[7]?.tags.push("y");
  return list.map((item) => item.tags);
}

export function case_two_links(): (i32 | undefined)[] {
  const list = items();
  list[1]?.inner?.tags.push("deep");
  list[0]?.inner?.tags.push("absent");
  return [list[1]?.inner?.tags.length, list[0]?.inner?.tags.length];
}

export function case_found_element(): string[] {
  const list = items();
  list.find((item) => item.name === "b")?.tags.push("found");
  list.find((item) => item.name === "z")?.tags.push("lost");
  return list.flatMap((item) => item.tags);
}

export function case_popped_value_of_the_chain(): string[] {
  const list = items();
  const taken = list[1]?.tags.pop() ?? "none";
  const missing = list[5]?.tags.pop() ?? "none";
  return [taken, missing, `${list[1]!.tags.length}`];
}

export function case_argument_is_not_evaluated(): string[] {
  const list = items();
  let calls: i32 = 0;
  const next = (): string => {
    calls += 1;
    return `n${calls}`;
  };
  list[9]?.tags.push(next());
  list[0]?.tags.push(next());
  return [...list[0]!.tags, `${calls}`];
}

class Lamp {
  level: i32 = 0;

  raise(amount: i32): i32 {
    this.level += amount;
    return this.level;
  }
}

export function case_method(): (i32 | undefined)[] {
  const room: { lamp?: Lamp; spare?: Lamp } = { lamp: new Lamp() };
  const first = room.lamp?.raise(2);
  const second = room.lamp?.raise(3);
  return [first, second, room.spare?.raise(1), room.lamp?.level];
}

export function case_local_name(): string[] {
  const list = items();
  const inner = list[1]?.inner;
  inner?.tags.push("one");
  inner?.tags.push("two");
  return list[1]?.inner?.tags ?? [];
}
