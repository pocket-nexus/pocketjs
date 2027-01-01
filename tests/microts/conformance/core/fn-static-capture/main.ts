// A function that is passed to another one and called there reads and writes the variables around
// it, not copies of them.
import type { i32 } from "@pocketjs/framework/solid/std";

function repeat(times: i32, action: (index: i32) => void): void {
  for (let i: i32 = 0; i < times; i++) action(i);
}

export function case_assigned_by_the_callback(): i32[] {
  let total: i32 = 10;
  repeat(3, (index) => {
    total += index + 1;
  });
  const between = total;
  repeat(2, () => {
    total *= 2;
  });
  return [between, total];
}

export function case_named_callback_used_twice(): i32[] {
  let total: i32 = 0;
  let calls: i32 = 0;
  const add = (index: i32): void => {
    total += index;
    calls += 1;
  };
  repeat(3, add);
  repeat(4, add);
  add(100);
  return [total, calls];
}

export function case_assigned_between_two_uses(): i32 {
  let step: i32 = 1;
  let total: i32 = 0;
  const add = (): void => {
    total += step;
  };
  repeat(2, add);
  step = 10;
  repeat(2, add);
  return total;
}

export function case_parameter_is_assigned(): i32[] {
  const countdown = (left: i32): i32 => {
    repeat(3, () => {
      left -= 1;
    });
    return left;
  };
  return [countdown(10), countdown(0)];
}

function divide(values: readonly i32[], even: (value: i32) => void, odd: (value: i32) => void): void {
  for (const value of values) {
    if (value % 2 === 0) even(value);
    else odd(value);
  }
}

export function case_two_callbacks(): i32[] {
  let evens: i32 = 0;
  let odds: i32 = 0;
  divide(
    [1, 2, 3, 4],
    (value) => {
      evens += value;
    },
    (value) => {
      odds += value * 10;
    },
  );
  return [evens, odds];
}

export function case_two_callbacks_assign_one_variable(): string {
  let trace = "";
  divide(
    [1, 2, 4, 3],
    (value) => {
      trace += `e${value}`;
    },
    (value) => {
      trace += `o${value}`;
    },
  );
  return trace;
}

export function case_same_callback_twice_in_one_call(): i32 {
  let calls: i32 = 0;
  const count = (): void => {
    calls += 1;
  };
  divide([5, 6, 7], count, count);
  return calls;
}

function firstMatch(limit: i32, test: (value: i32) => boolean): i32 {
  for (let i: i32 = 0; i < limit; i++) if (test(i)) return i;
  return -1;
}

export function case_result_and_assignment(): i32[] {
  let tested: i32 = 0;
  const found = firstMatch(10, (value) => {
    tested += 1;
    return value * value > 20;
  });
  const missing = firstMatch(0, () => {
    tested += 100;
    return true;
  });
  return [found, missing, tested];
}

export function case_callback_calls_a_helper(): string {
  let text = "";
  const write = (part: string): void => {
    text += part;
  };
  repeat(3, (index) => {
    write(`${index}`);
    write(";");
  });
  write("end");
  return text;
}

export function case_variable_of_the_loop_around(): i32[] {
  const sums: i32[] = [];
  for (let round: i32 = 1; round <= 3; round++) {
    let sum: i32 = 0;
    repeat(round, (index) => {
      sum += index + round;
    });
    sums.push(sum);
  }
  return sums;
}

export function case_function_reference_and_lambda(): i32[] {
  const own: i32[] = [];
  const apply = (value: i32, step: (value: i32) => i32): i32 => step(value);
  let offset: i32 = 1;
  own.push(apply(5, triple));
  own.push(apply(5, (value) => {
    offset += value;
    return offset;
  }));
  own.push(offset);
  return own;
}

function triple(value: i32): i32 {
  return value * 3;
}

export function case_one_callback_writes_what_the_other_reads(): i32[] {
  const seen: i32[] = [];
  let largest: i32 = 0;
  divide(
    [2, 1, 6, 3],
    (value) => {
      largest = value;
    },
    (value) => {
      seen.push(largest * 10 + value);
    },
  );
  return [...seen, largest];
}
