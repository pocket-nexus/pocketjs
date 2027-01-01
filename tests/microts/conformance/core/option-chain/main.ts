import type { i32 } from "@pocketjs/framework/solid/std";

interface Engine {
  power: i32;
  name?: string;
}

interface Car {
  engine?: Engine;
  seats: i32[];
  honk?: (times: i32) => string;
}

const race: Car = { engine: { power: 300, name: "v8" }, seats: [1], honk: (times) => "beep".repeat(times) };
const cart: Car = { seats: [] };

export function case_field(): (i32 | undefined)[] {
  return [race.engine?.power, cart.engine?.power];
}

export function case_field_with_default(): i32[] {
  return [race.engine?.power ?? 0, cart.engine?.power ?? 0];
}

export function case_optional_of_optional(): (string | undefined)[] {
  const plain: Car = { engine: { power: 1 }, seats: [] };
  return [race.engine?.name, plain.engine?.name, cart.engine?.name];
}

export function case_method_on_result(): (string | undefined)[] {
  return [race.engine?.name?.toUpperCase(), cart.engine?.name?.toUpperCase()];
}

export function case_element(): (i32 | undefined)[] {
  const pick = (car: Car | undefined): i32 | undefined => car?.seats[0];
  return [pick(race), pick(cart), pick(undefined)];
}

export function case_optional_index(): (i32 | undefined)[] {
  const first = (values: i32[] | undefined): i32 | undefined => values?.[0];
  return [first([5, 6]), first(undefined)];
}

export function case_optional_call(): (string | undefined)[] {
  return [race.honk?.(2), cart.honk?.(2)];
}

export function case_arguments_not_evaluated(): i32 {
  let calls: i32 = 0;
  const count = (): i32 => {
    calls += 1;
    return 1;
  };
  cart.honk?.(count());
  race.honk?.(count());
  return calls;
}

export function case_comparison(): boolean[] {
  return [race.engine?.power === 300, cart.engine?.power === 300, cart.engine?.power === undefined];
}

export function case_length(): i32 {
  const size = (values: string[] | undefined): i32 => values?.length ?? -1;
  return size(["a", "b"]) * 10 + size(undefined);
}

// The result is a part of the car: the host cannot receive an object whose type has a function.
export function case_write_through_narrowed_chain(): i32 | undefined {
  const car: Car = { engine: { power: 10 }, seats: [] };
  if (car.engine?.power === 10) car.engine.power = 11;
  return car.engine?.power;
}
