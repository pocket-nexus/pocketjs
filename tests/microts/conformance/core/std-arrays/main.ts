import { filter, find, len, map, some, type i32 } from "@pocketjs/framework/solid/std";

interface Unit {
  name: string;
  hp: i32;
}

const units: Unit[] = [
  { name: "scout", hp: 3 },
  { name: "tank", hp: 20 },
];

export function case_map(): string[] {
  return map(units, (unit) => unit.name);
}

export function case_map_with_index(): i32[] {
  return map(units, (unit, index) => unit.hp * (index + 1));
}

export function case_filter(): Unit[] {
  return filter(units, (unit) => unit.hp > 5);
}

export function case_find(): (Unit | undefined)[] {
  return [find(units, (unit) => unit.name === "tank"), find(units, (unit) => unit.hp === 0)];
}

export function case_some(): boolean[] {
  return [some(units, (unit) => unit.hp < 5), some(units, (unit) => unit.hp < 0)];
}

export function case_len(): i32[] {
  return [len(units), len(filter(units, (unit) => unit.hp > 100))];
}

export function case_nested(): string {
  return map(
    filter(units, (unit) => unit.hp < 10),
    (unit) => `${unit.name}!`,
  ).join("");
}
