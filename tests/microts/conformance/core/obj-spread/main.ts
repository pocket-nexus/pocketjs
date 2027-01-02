import type { i32 } from "@pocketjs/framework/solid/std";

interface Settings {
  volume: i32;
  muted: boolean;
  name: string;
  keys?: string[];
}

const defaults: Settings = { volume: 5, muted: false, name: "default" };

export function case_copy(): Settings {
  return { ...defaults };
}

export function case_override(): Settings {
  return { ...defaults, volume: 9 };
}

export function case_field_computed_from_source(): Settings {
  return { ...defaults, volume: defaults.volume + 1, name: defaults.name.toUpperCase() };
}

export function case_two_spreads(): { a: i32; b: i32; c: i32 } {
  const first: { a: i32; b: i32 } = { a: 1, b: 2 };
  const second: { b: i32; c: i32 } = { b: 20, c: 30 };
  return { ...first, ...second };
}

export function case_source_unchanged(): Settings[] {
  const source: Settings = { volume: 1, muted: false, name: "s" };
  const changed: Settings = { ...source, muted: true };
  return [source, changed];
}

export function case_change_after_spread(): i32[] {
  const source: Settings = { volume: 1, muted: false, name: "s" };
  const changed: Settings = { ...source };
  changed.volume = 2;
  source.volume = 3;
  return [source.volume, changed.volume];
}

export function case_nested_update(): { id: i32; settings: Settings } {
  const user: { id: i32; settings: Settings } = { id: 1, settings: defaults };
  return { ...user, settings: { ...user.settings, name: "nested" } };
}

export function case_add_optional(): Settings[] {
  return [{ ...defaults, keys: ["a"] }, { ...defaults }];
}

export function case_spread_of_call(): Settings {
  const make = (volume: i32): Settings => ({ ...defaults, volume });
  return { ...make(3), name: "made" };
}

export function case_repeated_updates(): Settings {
  let state: Settings = { ...defaults };
  for (let i: i32 = 0; i < 3; i++) state = { ...state, volume: state.volume * 2, muted: !state.muted };
  return state;
}
