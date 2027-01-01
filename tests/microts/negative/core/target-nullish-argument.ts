// The argument is an optional object, or another one when it is absent.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Box {
  count: i32;
}

const bump = (target: Box): void => {
  target.count += 1;
};


export function case_nullish(): i32[] {
  const state: { selected?: Box; fallback: Box } = { fallback: { count: 0 } };
  bump(state.selected ?? state.fallback); // @error MT7031
  return [state.fallback.count, state.selected?.count ?? -1];
}
