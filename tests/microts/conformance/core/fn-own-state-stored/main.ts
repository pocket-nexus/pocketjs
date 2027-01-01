// A closure that writes its own variable is stored and called from its place. Every call sees the
// state the last one left, and two closures of one function have two states.
import type { i32 } from "@pocketjs/framework/solid/std";

function counter(start: i32): () => i32 {
  let count = start;
  return () => {
    count += 1;
    return count;
  };
}

interface Source {
  name: string;
  next: () => i32;
}

export function case_field_of_an_object(): i32[] {
  const ids: Source = { name: "ids", next: counter(0) };
  const keys: Source = { name: "keys", next: counter(100) };
  ids.next();
  keys.next();
  return [ids.next(), keys.next(), ids.next()];
}

function draw(source: Source, times: i32): string {
  let text = source.name;
  for (let i: i32 = 0; i < times; i++) text += ` ${source.next()}`;
  return text;
}

export function case_called_through_a_parameter(): string[] {
  const source: Source = { name: "s", next: counter(5) };
  const first = draw(source, 2);
  return [first, draw(source, 1), `${source.next()}`];
}

export function case_elements_of_an_array(): i32[] {
  const counters: (() => i32)[] = [counter(0), counter(10)];
  counters[0]!();
  counters[0]!();
  counters[1]!();
  return counters.map((next) => next());
}

export function case_moved_into_a_field(): i32[] {
  const next = counter(0);
  next();
  next();
  const source: Source = { name: "moved", next };
  return [source.next(), source.next()];
}

export function case_replaced(): i32[] {
  const source: Source = { name: "r", next: counter(0) };
  const first = source.next();
  source.next = counter(50);
  return [first, source.next(), source.next()];
}

// The parameter is the variable the closure writes.
const countdown = (left: i32): (() => i32) => () => {
  if (left > 0) left -= 1;
  return left;
};

export function case_parameter_is_the_state(): i32[] {
  const a = countdown(2);
  const b = countdown(9);
  return [a(), a(), a(), b()];
}

const toggle = (): (() => boolean) => {
  let on = false;
  return () => {
    on = !on;
    return on;
  };
};

export function case_boolean_state(): boolean[] {
  const flip = toggle();
  return [flip(), flip(), flip(), toggle()()];
}

const averager = (): ((value: i32) => string) => {
  const state: { sum: i32; seen: i32[] } = { sum: 0, seen: [] };
  let calls: i32 = 0;
  return (value) => {
    calls += 1;
    state.sum += value;
    state.seen.push(value);
    return `${calls}:${state.sum}:${state.seen.join("+")}`;
  };
};

export function case_object_and_number_state(): string[] {
  const left = averager();
  const right = averager();
  return [left(1), left(2), right(10), left(3)];
}

class Tickets {
  private readonly next: () => i32;

  constructor(first: i32) {
    this.next = counter(first - 1);
  }

  take(): string {
    return `#${this.next()}`;
  }
}

export function case_field_of_an_instance(): string[] {
  const a = new Tickets(1);
  const b = new Tickets(500);
  return [a.take(), a.take(), b.take(), a.take()];
}

const sequence: Source = { name: "module", next: counter(0) };

export function case_module_variable(): i32 {
  sequence.next();
  return sequence.next();
}

export function case_module_variable_keeps_its_state(): string {
  return draw(sequence, 2);
}

export function case_name_of_a_field(): i32[] {
  const source: Source = { name: "n", next: counter(0) };
  const next = source.next;
  next();
  return [source.next(), next(), source.next()];
}

export function case_name_of_an_element(): i32[] {
  const counters: (() => i32)[] = [counter(0), counter(10)];
  const second = counters[1]!;
  second();
  return [counters[1]!(), second(), counters[0]!()];
}
