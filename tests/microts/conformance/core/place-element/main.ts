// A function that returns an element of its argument, or a field of one, returns the object in the
// array: a write through the result is a write to the array.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Slot {
  name: string;
  count: i32;
  tags: string[];
}

const slots = (): Slot[] => [
  { name: "a", count: 1, tags: [] },
  { name: "b", count: 2, tags: [] },
  { name: "c", count: 3, tags: [] },
];

const counts = (list: readonly Slot[]): i32[] => list.map(({ count }) => count);

function at(list: Slot[], index: i32): Slot {
  return list[index]!;
}

export function case_assignment_to_the_result(): i32[] {
  const list = slots();
  at(list, 1).count = 20;
  at(list, 2).count += 30;
  at(list, 0).count++;
  return counts(list);
}

// The index is evaluated once.
export function case_compound_assignment(): i32[] {
  const list = slots();
  let calls: i32 = 0;
  const next = (): i32 => calls++;
  at(list, next()).count += 10;
  at(list, next()).count *= 10;
  return [...counts(list), calls];
}

export function case_mutating_call_on_the_result(): string[] {
  const list = slots();
  at(list, 2).tags.push("x");
  at(list, 2).tags.push("y");
  return list.map((slot) => slot.tags.join(""));
}

export function case_index_variable_changes_later(): i32[] {
  const list = slots();
  let index: i32 = 0;
  const slot = at(list, index);
  index = 2;
  slot.count = 100 + index;
  return counts(list);
}

export function case_two_results_at_once(): i32[] {
  const list = slots();
  const from = at(list, 2);
  const to = at(list, 0);
  to.count += from.count;
  from.count = 0;
  return [...counts(list), to.count];
}

export function case_same_element_twice(): i32[] {
  const list = slots();
  const one = at(list, 1);
  const two = at(list, 1);
  one.count = 5;
  two.count += 1;
  return [one.count, two.count, list[1]!.count];
}

function byName(list: Slot[], name: string): Slot | undefined {
  return list.find((slot) => slot.name === name);
}

export function case_optional_result(): i32[] {
  const list = slots();
  const found = byName(list, "b");
  if (found !== undefined) found.count = 50;
  const missing = byName(list, "z");
  if (missing !== undefined) missing.count = 60;
  return counts(list);
}

export function case_optional_result_asserted(): i32[] {
  const list = slots();
  byName(list, "c")!.count -= 1;
  return counts(list);
}

export function case_optional_result_in_a_chain(): string[] {
  const list = slots();
  byName(list, "a")?.tags.push("found");
  byName(list, "z")?.tags.push("lost");
  return list.flatMap((slot) => slot.tags);
}

function search(list: Slot[], least: i32): Slot | undefined {
  for (let i: i32 = 0; i < list.length; i++) {
    if (list[i]!.count >= least) return list[i];
  }
  return undefined;
}

export function case_returned_from_a_loop(): (i32 | undefined)[] {
  const list = slots();
  const second = search(list, 2);
  if (second !== undefined) second.count = -2;
  const third = search(list, 2);
  if (third !== undefined) third.count = -3;
  return [...counts(list), search(list, 2)?.count];
}

function firstTagged(list: Slot[]): Slot | undefined {
  for (const slot of list) if (slot.tags.length > 0) return slot;
  return undefined;
}

export function case_loop_variable_is_returned(): i32[] {
  const list = slots();
  list[1]!.tags.push("t");
  const tagged = firstTagged(list);
  if (tagged) tagged.count = 77;
  return counts(list);
}

function larger(list: Slot[], a: i32, b: i32): Slot {
  if (list[a]!.count > list[b]!.count) return list[a]!;
  return list[b]!;
}

export function case_two_returns(): i32[] {
  const list = slots();
  larger(list, 0, 1).count = 0;
  larger(list, 2, 1).count = 9;
  return counts(list);
}

const tagsOf = (list: Slot[], index: i32): string[] => list[index]!.tags;

export function case_field_of_an_element(): string[] {
  const list = slots();
  const tags = tagsOf(list, 1);
  tags.push("p");
  tagsOf(list, 1).push("q");
  tags[0] = "r";
  return list[1]!.tags;
}

class Bag {
  list: Slot[] = slots();
  best: Slot = { name: "best", count: 0, tags: [] };

  slot(index: i32): Slot {
    return this.list[index]!;
  }

  top(): Slot {
    return this.best;
  }
}

export function case_method(): i32[] {
  const bag = new Bag();
  bag.slot(1).count = 11;
  bag.top().count = bag.slot(1).count + 1;
  const top = bag.top();
  top.count += 1;
  return [...counts(bag.list), bag.best.count];
}
