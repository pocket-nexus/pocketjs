// A function that returns its parameter returns the object of the caller.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Box {
  count: i32;
  log: string[];
}

const box = (): Box => ({ count: 0, log: [] });

function add(target: Box, amount: i32): Box {
  target.count += amount;
  target.log.push(`+${amount}`);
  return target;
}

export function case_nested_calls(): Box {
  const own = box();
  add(add(add(own, 1), 2), 3);
  return own;
}

export function case_field(): i32[] {
  const shelf: { top: Box; bottom: Box } = { top: box(), bottom: box() };
  add(add(shelf.bottom, 4), 5);
  return [shelf.top.count, shelf.bottom.count];
}

export function case_element(): i32[] {
  const boxes: Box[] = [box(), box(), box()];
  for (let i: i32 = 0; i < boxes.length; i++) add(add(boxes[i]!, i), 1);
  return boxes.map(({ count }) => count);
}

export function case_temporary(): string {
  return add(add(box(), 1), 2).log.join("");
}

export function case_result_is_written(): i32[] {
  const own = box();
  add(own, 2).count *= 10;
  const first = own.count;
  add(own, 1).log.push("end");
  return [first, own.count, own.log.length];
}

export function case_result_under_a_name(): Box {
  const own = box();
  const same = add(own, 1);
  same.count = 40;
  own.count += 2;
  same.log.push(`${same.count}`);
  return own;
}

// The function reads one parameter and returns the other.
function pour(from: Box, into: Box): Box {
  into.count += from.count;
  return into;
}

export function case_second_parameter(): i32[] {
  const a = add(box(), 3);
  const b = add(box(), 4);
  const c = box();
  pour(b, pour(a, c)).count += 100;
  return [a.count, b.count, c.count];
}

function touch<T extends { count: i32 }>(target: T): T {
  target.count += 1;
  return target;
}

export function case_generic(): string {
  const own = box();
  touch(touch(own)).log.push("generic");
  const plain: { count: i32 } = { count: 5 };
  touch(plain).count *= 2;
  return `${own.count} ${own.log.join("")} ${plain.count}`;
}

function pushAll(values: i32[], more: readonly i32[]): i32[] {
  for (const value of more) values.push(value);
  return values;
}

export function case_array(): i32[] {
  const values: i32[] = [1];
  pushAll(pushAll(values, [2, 3]), [4])[0] = 9;
  return [...values, pushAll(values, [5]).length];
}
