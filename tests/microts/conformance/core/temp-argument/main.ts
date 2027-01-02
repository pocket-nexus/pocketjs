// The function writes its parameter, and the argument is a new object without a name. The write is
// on that object: the function sees it, and nothing else does.
import type { i32 } from "@pocketjs/framework/solid/std";

const bump = (counter: { count: i32 }): void => {
  counter.count += 1;
  console.log("count", counter.count);
};

export function case_object_literal(): void {
  bump({ count: 1 });
  bump({ count: 1 });
}

function takeLast(values: i32[]): i32 {
  return values.pop() ?? -1;
}

export function case_array_literal(): i32[] {
  return [takeLast([1, 2, 3]), takeLast([])];
}

const numbers = (): i32[] => [3, 1, 2];

function clear(values: i32[]): i32 {
  let removed: i32 = 0;
  while (values.length > 0) {
    values.pop();
    removed++;
  }
  return removed * 10 + values.length;
}

export function case_result_of_a_function(): i32[] {
  return [clear(numbers()), numbers().length];
}

const append = (values: i32[]): void => {
  values.push(0);
};

function pad(values: i32[], count: i32): i32 {
  for (let i: i32 = 0; i < count; i++) append(values);
  return values.length;
}

export function case_written_by_the_inner_function(): i32[] {
  const source: i32[] = [1, 2];
  return [pad(source.map((value) => value * 2), 3), source.length];
}

// A spread is a new array, so the source keeps its elements.
export function case_spread_copy(): i32[] {
  const source: i32[] = [1, 2];
  return [takeLast([...source]), pad([...source, 5], 1), source.length];
}

// The object in the literal had a name, which is not used afterwards.
export function case_named_object_in_a_literal(): i32 {
  const inner: { count: i32 } = { count: 5 };
  const bumpInner = (outer: { inner: { count: i32 } }): i32 => {
    outer.inner.count += 1;
    return outer.inner.count;
  };
  return bumpInner({ inner });
}

class Meter {
  value: i32 = 0;
}

const raise = (meter: Meter, amount: i32): i32 => {
  meter.value += amount;
  return meter.value;
};

export function case_new_instance(): i32 {
  return raise(new Meter(), 3) + raise(new Meter(), 4);
}

export function case_fresh_either_way(): i32[] {
  const count = (many: boolean): i32 => takeLast(many ? [1, 2, 3] : numbers());
  return [count(true), count(false)];
}
