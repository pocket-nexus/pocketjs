import type { i32 } from "@pocketjs/framework/solid/std";

class Counter {
  count: i32 = 0;
  constructor(readonly name: string) {}

  add(amount: i32): i32 {
    this.count += amount;
    return this.count;
  }

  addTwice(amount: i32): i32 {
    this.add(amount);
    return this.add(amount);
  }
}

export function case_method_calls_method(): i32[] {
  const counter = new Counter("a");
  return [counter.addTwice(3), counter.add(1), counter.count];
}

export function case_instances_in_an_array(): string[] {
  const counters: Counter[] = [new Counter("a"), new Counter("b")];
  counters[0]!.add(1);
  counters[1]!.add(2);
  counters[1]!.add(3);
  counters.push(new Counter("c"));
  return counters.map((counter) => `${counter.name}${counter.count}`);
}

function addAll(counter: Counter, amounts: readonly i32[]): void {
  for (const amount of amounts) counter.add(amount);
}

export function case_instance_as_argument(): i32 {
  const counter = new Counter("x");
  addAll(counter, [1, 2, 3]);
  addAll(counter, [10]);
  return counter.count;
}

class Inventory {
  items: { name: string; count: i32 }[] = [];
  changes: Counter = new Counter("changes");

  put(name: string, count: i32): void {
    const at: i32 = this.items.findIndex((item) => item.name === name);
    if (at < 0) this.items.push({ name, count });
    else this.items[at]!.count += count;
    this.changes.add(1);
  }

  take(name: string): boolean {
    const before: i32 = this.items.length;
    this.items = this.items.filter((item) => item.name !== name);
    const removed = this.items.length < before;
    if (removed) this.changes.add(1);
    return removed;
  }

  total(): i32 {
    return this.items.reduce((sum: i32, item) => sum + item.count, 0);
  }
}

export function case_composition(): string {
  const bag = new Inventory();
  bag.put("apple", 2);
  bag.put("rope", 1);
  bag.put("apple", 3);
  const removed = bag.take("rope");
  const missing = bag.take("lamp");
  return `${bag.total()} ${bag.changes.count} ${removed} ${missing}`;
}

const shared = new Counter("module");

export function case_module_instance(): i32 {
  return shared.add(5);
}

export function case_module_instance_keeps_state(): i32 {
  return shared.add(5);
}

class Machine {
  private state: "off" | "on" = "off";
  private log: string[] = [];

  toggle(): void {
    this.state = this.state === "off" ? "on" : "off";
    this.log.push(this.state);
  }

  history(): string {
    return this.log.join(">");
  }
}

export function case_enum_field(): string {
  const machine = new Machine();
  machine.toggle();
  machine.toggle();
  machine.toggle();
  return machine.history();
}

class Scaler {
  factor: i32 = 3;

  scale(values: readonly i32[]): i32[] {
    return values.map((value) => value * this.factor);
  }
}

export function case_arrow_in_method(): i32[] {
  return new Scaler().scale([1, 2]);
}
