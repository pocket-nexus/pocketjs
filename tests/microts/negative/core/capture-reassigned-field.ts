// The closure is a field of an object that a function returns.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Gauge {
  name: string;
  read: () => i32;
}

function createGauge(name: string): Gauge {
  let level: i32 = 1;
  const gauge: Gauge = { name, read: () => level * 10 };
  level = name.length; // @error MT7010
  return gauge;
}

export function case_returned_object(): i32 {
  return createGauge("fuel").read();
}
