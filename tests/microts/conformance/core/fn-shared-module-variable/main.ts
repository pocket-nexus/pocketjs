// Stored closures that read and write one module-level variable.
import type { i32 } from "@pocketjs/framework/solid/std";

export let count: i32 = 0;
export const log: string[] = [];
export const probes = ["count", "log"];

interface Controls {
  increment: () => void;
  read: () => i32;
}

const controls: Controls = {
  increment: () => {
    count += 1;
  },
  read: () => count,
};

export function case_two_fields(): i32 {
  controls.increment();
  controls.increment();
  return controls.read();
}

const steps: ((amount: i32) => void)[] = [
  (amount) => {
    count += amount;
  },
  (amount) => {
    count *= amount;
  },
];

export function case_two_elements(): i32 {
  for (const step of steps) step(3);
  return controls.read();
}

export function case_assigned_outside(): i32[] {
  const before = controls.read();
  count = 50;
  return [before, controls.read()];
}

const writers: Record<"info" | "warn", (text: string) => void> = {
  info: (text) => {
    log.push(text);
  },
  warn: (text) => {
    log.push(`! ${text}`);
  },
};

export function case_shared_array(): i32 {
  writers.info("start");
  writers.warn("low");
  writers.info("end");
  return log.length;
}

function makeReset(value: i32): () => void {
  return () => {
    count = value;
  };
}

export function case_returned_closure_writes(): i32 {
  const reset = makeReset(7);
  controls.increment();
  reset();
  return count;
}
