// An object may be read through a type with fewer properties. Writing it while it has a name of each
// type is `negative/core/narrow-*.ts`; the generic form is `generic-parameter-mutation`.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

interface Named {
  name: string;
}

interface Sized {
  width: f64;
  height: f64;
}

interface Sprite extends Named, Sized {
  frame: i32;
}

const sprite: Sprite = { name: "hero", width: 16, height: 24, frame: 3 };

const greet = (thing: Named): string => `hello ${thing.name}`;
const area = (box: Sized): f64 => box.width * box.height;

export function case_argument(): string {
  return greet(sprite);
}

export function case_two_views(): string {
  return `${greet(sprite)} ${area(sprite)}`;
}

export function case_same_function_from_two_shapes(): f64[] {
  const room: { width: f64; height: f64; floor: i32 } = { width: 3, height: 4, floor: 2 };
  return [area(sprite), area(room), area({ width: 1, height: 1 })];
}

export function case_assignment(): string {
  const named: Named = sprite;
  return named.name;
}

export function case_field_read_after_call(): i32 {
  const before: i32 = sprite.frame;
  greet(sprite);
  return before + sprite.frame;
}

export function case_callback_parameter(): string[] {
  const sprites: Sprite[] = [sprite, { ...sprite, name: "villain" }];
  return sprites.map((thing) => greet(thing));
}

export function case_array_element(): string {
  const names: Named[] = [];
  const other: Named = { name: "plain" };
  names.push(sprite);
  names.push(other);
  return names.map((thing) => thing.name).join(",");
}

// The argument is written before and after the call, by its own name.
export function case_reading_call_between_writes(): string[] {
  const local: Sprite = { name: "a", width: 1, height: 2, frame: 0 };
  const before = greet(local);
  local.name = "b";
  return [before, greet(local)];
}

export function case_nested_field(): string {
  const owner: { pet: Sprite; id: i32 } = { pet: sprite, id: 1 };
  const describe = (value: { pet: Sprite }): string => value.pet.name;
  return describe(owner);
}

// The wider name is not used after the write, so the object has one name.
export function case_written_under_the_narrower_name(): string {
  const local: Sprite = { name: "a", width: 1, height: 2, frame: 0 };
  const named: Named = local;
  named.name += "!";
  return named.name;
}
