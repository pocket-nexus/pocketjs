// A local names a new object that no other name holds, or a part of one. The new object exists as
// long as the local is used.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Slot {
  name: string;
  count: i32;
  tags: string[];
}

const slots = (): Slot[] => [
  { name: "a", count: 1, tags: [] },
  { name: "b", count: 2, tags: [] },
];

const at = (list: Slot[], index: i32): Slot => list[index]!;
const byName = (list: Slot[], name: string): Slot | undefined => list.find((slot) => slot.name === name);

class Tally {
  total: i32 = 0;
  parts: i32[] = [];

  add(amount: i32): Tally {
    this.total += amount;
    this.parts.push(amount);
    return this;
  }
}

export function case_result_of_a_method(): i32[] {
  const tally = new Tally().add(7);
  tally.add(8);
  const before = tally.total;
  tally.add(1).add(2);
  return [before, tally.total, ...tally.parts];
}

export function case_two_names(): i32[] {
  const tally = new Tally().add(7);
  const same = tally.add(1);
  same.add(2);
  tally.total *= 10;
  return [tally.total, same.total, same.parts.length];
}

export function case_field(): i32[] {
  const parts = new Tally().add(3).parts;
  parts.push(4);
  parts[0] = 30;
  return parts;
}

export function case_element(): string {
  const slot = at(slots(), 1);
  slot.count += 5;
  slot.tags.push("t");
  slot.tags.push(`${slot.count}`);
  return `${slot.name}${slot.count}${slot.tags.join("")}`;
}

export function case_element_without_a_function(): i32 {
  const slot = slots()[0]!;
  slot.count = 41;
  slot.count += 1;
  return slot.count;
}

export function case_optional_element(): i32[] {
  const find = (name: string): i32 => {
    const found = byName(slots(), name);
    if (found === undefined) return -1;
    found.count *= 100;
    found.count += 1;
    return found.count;
  };
  return [find("b"), find("z"), find("a")];
}

export function case_new_object_in_each_round(): i32[] {
  const totals: i32[] = [];
  for (let i: i32 = 0; i < 3; i++) {
    const tally = new Tally().add(i);
    tally.add(10);
    totals.push(tally.total);
  }
  return totals;
}

const changed = (index: i32): Slot => {
  const slot = at(slots(), index);
  slot.name += "!";
  return slot;
};

export function case_returned(): Slot[] {
  const slot = changed(1);
  slot.count = 0;
  return [slot, changed(0)];
}

export function case_stored(): string {
  const kept: Slot[] = [];
  for (const name of ["b", "a"]) {
    const slot = byName(slots(), name);
    if (slot !== undefined) {
      slot.tags.push("kept");
      kept.push(slot);
    }
  }
  kept[0]!.count = 20;
  return kept.map(({ name, count, tags }) => `${name}${count}${tags.length}`).join(" ");
}
