// An object in a signal is replaced by a spread of the old one.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

interface Settings {
  volume: i32;
  name: string;
  theme: { dark: boolean; accent: i32 };
}

const [settings, setSettings] = createSignal<Settings>({ volume: 5, name: "a", theme: { dark: false, accent: 1 } });
const volume = createMemo(() => settings().volume);
const theme = createMemo(() => settings().theme);

createEffect(() => console.log("volume", volume()));
// The spread keeps the nested object, so the memo has the same value and the effect does not run.
createEffect(() => console.log("theme", theme().dark, theme().accent));
createEffect(() => console.log("name", settings().name));

export function case_one_field(): i32 {
  setSettings({ ...settings(), volume: 6 });
  return settings().volume;
}
export function case_in_an_updater(): void {
  setSettings((old) => ({ ...old, name: `${old.name}b` }));
}
export function case_nested(): Settings {
  setSettings((old) => ({ ...old, theme: { ...old.theme, dark: true } }));
  return settings();
}
export function case_nothing_different(): void {
  setSettings((old) => ({ ...old }));
}
