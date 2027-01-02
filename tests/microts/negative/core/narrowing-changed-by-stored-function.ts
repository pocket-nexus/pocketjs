// A function from a field runs between the test and the use.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Door {
  key: i32 | null;
}

const door: Door = { key: 4 };
const hooks: { run: () => void }[] = [];
hooks.push({ run: () => { door.key = null; } });

export function case_key(): i32 {
  if (door.key === null) return -1;
  for (const hook of hooks) hook.run();
  return door.key; // @error MT7033
}
