import type { i32 } from "@pocketjs/framework/solid/std";

interface Item {
  id: i32;
  name: string;
}

const values: i32[] = [4, 8, 15, 16, 23, 42];
const items: Item[] = [
  { id: 1, name: "sword" },
  { id: 2, name: "shield" },
  { id: 3, name: "sword" },
];

export function case_some(): boolean[] {
  const none: i32[] = [];
  return [values.some((value) => value > 40), values.some((value) => value > 50), none.some(() => true)];
}

export function case_every(): boolean[] {
  const none: i32[] = [];
  return [values.every((value) => value > 0), values.every((value) => value % 2 === 0), none.every(() => false)];
}

export function case_find(): (i32 | undefined)[] {
  return [values.find((value) => value > 10), values.find((value) => value > 100)];
}

export function case_find_object(): string {
  const shield = items.find((item) => item.id === 2);
  const missing = items.find((item) => item.id === 9);
  return `${shield?.name} ${missing?.name}`;
}

export function case_find_index(): i32[] {
  return [values.findIndex((value) => value === 15), values.findIndex((value) => value === 0)];
}

export function case_find_last(): (i32 | undefined)[] {
  return [values.findLast((value) => value % 2 === 1), values.findLast((value) => value < 0)];
}

export function case_find_last_index(): i32[] {
  return [items.findLastIndex((item) => item.name === "sword"), items.findLastIndex((item) => item.name === "bow")];
}

export function case_with_index(): (i32 | undefined)[] {
  return [values.find((_, index) => index === 3), values.findIndex((value, index) => value > index * 9)];
}

export function case_stops_at_the_first_match(): i32[] {
  let visited: i32 = 0;
  const found = values.some((value) => {
    visited += 1;
    return value === 15;
  });
  return [found ? 1 : 0, visited];
}

export function case_every_stops_at_the_first_failure(): i32 {
  let visited: i32 = 0;
  values.every((value) => {
    visited += 1;
    return value < 16;
  });
  return visited;
}

interface Tagged {
  id: i32;
  tags?: string[];
}

const tagged: Tagged[] = [{ id: 1 }, { id: 2, tags: ["x"] }, { id: 3, tags: [] }];

export function case_an_absent_answer_is_a_no(): i32[] {
  const withX = tagged.filter((item) => item.tags?.includes("x"));
  const first = tagged.findIndex((item) => item.tags);
  return [withX.length, first, tagged.some((item) => item.tags?.length) ? 1 : 0, tagged.every((item) => item.tags) ? 1 : 0];
}
