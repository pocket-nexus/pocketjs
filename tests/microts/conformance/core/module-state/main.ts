import type { i32 } from "@pocketjs/framework/solid/std";
import { count, history, increment, reset, setStep } from "./counter.ts";
import * as counter from "./counter.ts";

export let observed: i32 = -1;
export let names: string[] = ["start"];
export const totals: { calls: i32; last?: string } = { calls: 0 };
export const probes = ["observed", "names", "totals"];

function record(name: string): void {
  names.push(name);
  totals.calls += 1;
  totals.last = name;
  observed = count;
}

export function case_first_change(): i32 {
  record("first");
  return increment();
}

export function case_imported_binding_is_live(): i32[] {
  const before: i32 = count;
  increment();
  record("live");
  return [before, count];
}

export function case_private_state(): i32 {
  setStep(10);
  const value = increment();
  record("step");
  return value;
}

export function case_namespace_import(): i32 {
  counter.increment();
  record("namespace");
  return counter.count;
}

export function case_exported_array(): string[] {
  return history;
}

export function case_reset(): i32[] {
  const before: i32 = count;
  reset();
  record("reset");
  return [before, count];
}

export function case_reassign_exported_array(): i32 {
  names = names.filter((name) => name.length > 4);
  return names.length;
}
