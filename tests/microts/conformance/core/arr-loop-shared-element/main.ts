// A function gets an element of an array and runs over the same array, which it reaches by another name. It
// writes one field through the element and reads another one in the loop.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Unit {
  n: i32;
  weight: i32;
}

const units: Unit[] = [{ n: 1, weight: 10 }, { n: 2, weight: 20 }];

const addWeights = (unit: Unit): void => {
  for (const other of units) unit.n += other.weight;
};

export function case_for_of(): i32[] {
  addWeights(units[0]!);
  return units.map((unit) => unit.n);
}

const countUnits = (unit: Unit): i32 => {
  let count: i32 = 0;
  for (const _ of units) {
    unit.n += 1;
    count++;
  }
  return count;
};

export function case_element_not_used(): i32[] {
  const count = countUnits(units[1]!);
  return [count, units[1]!.n];
}

const addWeightsInCallback = (unit: Unit): void => {
  units.forEach((other) => {
    unit.n += other.weight;
  });
};

export function case_callback(): i32[] {
  addWeightsInCallback(units[1]!);
  return units.map((unit) => unit.n);
}

// The loop writes its elements, and reads another field through the parameter.
const spreadWeight = (unit: Unit): void => {
  units.forEach((other) => {
    other.n += unit.weight;
  });
};

export function case_written_in_the_loop(): i32[] {
  spreadWeight(units[0]!);
  return units.map((unit) => unit.n);
}

const addAll = (unit: Unit, all: Unit[]): void => {
  for (const other of all) unit.n += other.weight;
};

export function case_two_parameters(): i32[] {
  const own: Unit[] = [{ n: 0, weight: 1 }, { n: 0, weight: 2 }];
  addAll(own[1]!, own);
  return own.map((unit) => unit.n);
}

// The names reach the function with the loop through another function.
const forward = (unit: Unit, all: Unit[]): void => addAll(unit, all);

export function case_through_a_function(): i32[] {
  const own: Unit[] = [{ n: 0, weight: 3 }, { n: 0, weight: 4 }];
  forward(own[0]!, own);
  return own.map((unit) => unit.n);
}

class Group {
  members: Unit[] = [{ n: 0, weight: 5 }, { n: 0, weight: 6 }];

  share(unit: Unit): void {
    for (const member of this.members) unit.n += member.weight;
  }

  run(): i32[] {
    this.share(this.members[1]!);
    return this.members.map((member) => member.n);
  }
}

export function case_method(): i32[] {
  return new Group().run();
}
