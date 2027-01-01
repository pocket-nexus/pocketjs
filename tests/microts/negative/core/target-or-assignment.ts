// A field of an optional object is assigned, or of another one when it is absent.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Box {
  count: i32;
}


export function case_or(): i32[] {
  const state: { selected?: Box; fallback: Box } = { selected: { count: 1 }, fallback: { count: 2 } };
  (state.selected || state.fallback).count += 5; // @error MT7031
  return [state.fallback.count, state.selected?.count ?? -1];
}
