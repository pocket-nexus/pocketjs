// A method that writes `this` changes the object it is called on, wherever that object is.
import type { i32 } from "@pocketjs/framework/solid/std";

class Meter {
  value: i32 = 0;
  log: string[] = [];

  constructor(readonly limit: i32) {}

  add(amount: i32): boolean {
    this.value += amount;
    if (this.value <= this.limit) return true;
    this.value = this.limit;
    this.note("full");
    return false;
  }

  note(text: string): void {
    this.log.push(text);
  }
}

class Engine {
  fuel: Meter = new Meter(5);
  gauges: Meter[] = [new Meter(1), new Meter(100)];

  burn(amount: i32): void {
    this.fuel.add(amount);
    for (const gauge of this.gauges) gauge.add(amount);
  }
}

const text = (meter: Meter): string => `${meter.value}/${meter.limit} ${meter.log.join("")}`;

export function case_element(): string[] {
  const meters: Meter[] = [new Meter(3), new Meter(3)];
  meters[1]!.add(2);
  meters[1]!.add(2);
  return meters.map((meter) => text(meter));
}

export function case_variable_index(): string[] {
  const meters: Meter[] = [new Meter(1), new Meter(2), new Meter(3)];
  for (let i: i32 = 0; i < meters.length; i++) meters[i]!.add(i * 2);
  return meters.map((meter) => text(meter));
}

export function case_loop_item(): string[] {
  const meters: Meter[] = [new Meter(1), new Meter(9)];
  for (const meter of meters) meter.add(4);
  return meters.map((meter) => text(meter));
}

export function case_field_of_an_object(): string {
  const panel: { title: string; meter: Meter } = { title: "p", meter: new Meter(7) };
  panel.meter.add(3);
  panel.meter.note(panel.title);
  return text(panel.meter);
}

export function case_field_of_this(): string[] {
  const engine = new Engine();
  engine.burn(2);
  engine.burn(4);
  return [text(engine.fuel), ...engine.gauges.map((gauge) => text(gauge))];
}

export function case_alias(): string {
  const meters: Meter[] = [new Meter(10)];
  const first = meters[0]!;
  first.add(4);
  first.add(4);
  return text(meters[0]!);
}

export function case_optional_element(): (boolean | undefined)[] {
  const meters: Meter[] = [new Meter(1)];
  return [meters[0]?.add(1), meters[0]?.add(1), meters[1]?.add(1)];
}

function fill(meter: Meter): i32 {
  let steps: i32 = 0;
  while (meter.add(2)) steps++;
  return steps;
}

export function case_parameter(): string {
  const engine = new Engine();
  const steps = fill(engine.fuel);
  return `${steps} ${text(engine.fuel)}`;
}

const shared = new Engine();

export function case_module_variable(): string {
  shared.burn(1);
  shared.gauges[0]!.note("!");
  return text(shared.gauges[0]!);
}
