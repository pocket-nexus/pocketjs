// A new object is written before it has a name: by a method, by a method of an array.
import type { i32 } from "@pocketjs/framework/solid/std";

class Engine {
  speed: i32 = 0;
  log: string[] = [];

  init(): void {
    this.speed = 3;
    console.log("init", this.speed);
  }

  step(): i32 {
    this.speed += 1;
    return this.speed;
  }

  started(): Engine {
    this.speed = 10;
    this.log.push("started");
    return this;
  }
}

export function case_method_result_dropped(): void {
  new Engine().init();
}

export function case_method_result(): i32[] {
  return [new Engine().step(), new Engine().step()];
}

export function case_named_after_the_call(): string {
  const engine = new Engine().started();
  engine.step();
  return `${engine.speed} ${engine.log.join("")}`;
}

const create = (speed: i32): Engine => {
  const engine = new Engine();
  engine.speed = speed;
  return engine;
};

export function case_method_on_a_call_result(): i32 {
  return create(40).step();
}

export function case_stored_after_the_call(): i32[] {
  const engines: Engine[] = [];
  engines.push(new Engine().started());
  engines.push(new Engine());
  engines[0]!.step();
  return engines.map((engine) => engine.speed);
}

export function case_reverse_a_split(): string {
  return "one two three".split(" ").reverse().join(" ");
}

export function case_sort_a_literal(): i32[] {
  return [3, 1, 2].sort((a, b) => a - b);
}

export function case_copy_is_reversed(): i32[][] {
  const values: i32[] = [1, 2, 3];
  const reversed = [...values].reverse();
  const sorted = values.slice().sort((a, b) => b - a);
  reversed.push(0);
  sorted[0] = 9;
  return [values, reversed, sorted];
}

const numbers = (): i32[] => [7, 8, 9];

export function case_pop_a_call_result(): (i32 | undefined)[] {
  return [numbers().pop(), numbers().shift(), numbers().push(0), numbers().splice(1, 1)[0]];
}

export function case_filtered_then_sorted(): i32[][] {
  const values: i32[] = [5, 2, 8, 1];
  const large = values.filter((value) => value > 1).sort((a, b) => a - b);
  return [values, large];
}

export function case_two_in_one_expression(): string {
  return `${"b,a".split(",").sort().join("")}${"c,d".split(",").reverse().join("")}`;
}
