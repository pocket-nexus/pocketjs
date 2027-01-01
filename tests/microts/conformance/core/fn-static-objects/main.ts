// A callback writes through the objects it captured or got as arguments; the function around it
// sees the writes.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Unit {
  name: string;
  hp: i32;
  log: string[];
}

const units = (): Unit[] => [
  { name: "a", hp: 10, log: [] },
  { name: "b", hp: 20, log: [] },
];

function repeat(times: i32, action: (index: i32) => void): void {
  for (let i: i32 = 0; i < times; i++) action(i);
}

export function case_captured_object(): i32[] {
  const cursor: { x: i32; y: i32 } = { x: 0, y: 0 };
  repeat(3, (index) => {
    cursor.x += index;
    cursor.y = cursor.x * 2;
  });
  const between = cursor.y;
  cursor.x = 100;
  repeat(1, () => {
    cursor.y += cursor.x;
  });
  return [between, cursor.x, cursor.y];
}

export function case_captured_element(): i32[] {
  const list = units();
  const second = list[1]!;
  repeat(2, () => {
    second.hp -= 5;
  });
  return list.map((unit) => unit.hp);
}

export function case_named_callback(): string {
  const unit = units()[0]!;
  const hit = (amount: i32): void => {
    unit.hp -= amount;
    unit.log.push(`${unit.hp}`);
  };
  repeat(3, hit);
  unit.hp = 50;
  hit(1);
  return unit.log.join(" ");
}

class Meter {
  value: i32 = 0;

  add(amount: i32): void {
    this.value += amount;
  }
}

export function case_method_of_a_captured_instance(): i32 {
  const meter = new Meter();
  repeat(4, (index) => {
    meter.add(index);
  });
  meter.add(10);
  return meter.value;
}

function eachUnit(list: Unit[], action: (unit: Unit, index: i32) => void): void {
  for (let i: i32 = 0; i < list.length; i++) action(list[i]!, i);
}

export function case_element_is_the_argument(): string[] {
  const list = units();
  let total: i32 = 0;
  eachUnit(list, (unit, index) => {
    unit.hp += index + 1;
    unit.log.push("seen");
    total += unit.hp;
  });
  eachUnit(list, (unit) => {
    unit.name += "!";
  });
  return [...list.map((unit) => `${unit.name}${unit.hp}${unit.log.length}`), `${total}`];
}

function forEachOf(list: Unit[], action: (unit: Unit) => void): void {
  for (const unit of list) action(unit);
}

export function case_loop_variable_is_the_argument(): i32[] {
  const list = units();
  const bonus: { amount: i32 } = { amount: 1 };
  forEachOf(list, (unit) => {
    unit.hp += bonus.amount;
    bonus.amount *= 10;
  });
  return [...list.map((unit) => unit.hp), bonus.amount];
}

function edit(unit: Unit, change: (draft: Unit) => void): Unit {
  change(unit);
  unit.log.push("edited");
  return unit;
}

export function case_parameter_is_the_argument(): string {
  const unit = units()[1]!;
  edit(unit, (draft) => {
    draft.name = "c";
  }).hp += 1;
  return `${unit.name} ${unit.hp} ${unit.log.join("")}`;
}

export function case_objects_are_collected(): Unit[] {
  const strong: Unit[] = [];
  forEachOf(units(), (unit) => {
    if (unit.hp > 10) strong.push({ ...unit, name: "strong", log: [] });
  });
  strong[0]!.hp = 0;
  return strong;
}

function divide(list: Unit[], strong: (unit: Unit) => void, weak: (unit: Unit) => void): void {
  for (const unit of list) {
    if (unit.hp > 10) strong(unit);
    else weak(unit);
  }
}

export function case_two_callbacks_write_one_object(): string {
  const sum: { hp: i32; log: string[] } = { hp: 0, log: [] };
  divide(
    units(),
    (unit) => {
      sum.hp += unit.hp;
      sum.log.push(`+${unit.name}`);
    },
    (unit) => {
      sum.hp -= unit.hp;
      sum.log.push(`-${unit.name}`);
    },
  );
  return `${sum.hp} ${sum.log.join("")}`;
}
