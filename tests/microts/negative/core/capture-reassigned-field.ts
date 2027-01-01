// The closure is a field of an object that a function returns.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Gauge {
  name: string;
  read: () => i32;
}

function createGauge(name: string): Gauge {
  let level: i32 = 1;
  const gauge: Gauge = { name, read: () => level * 10 }; // @error MT7010
  level = name.length;
  return gauge;
}

export function case_returned_object(): i32 {
  return createGauge("fuel").read();
}
