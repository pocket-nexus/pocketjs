// The deleted property is selected by a variable.
import type { i32 } from "@pocketjs/framework/solid/std";

type Slot = "head" | "hand";

const drop = (worn: Partial<Record<Slot, string>>, slot: Slot): void => {
  delete worn[slot]; // @error MT2001 "delete"
};

export function case_variable_key(): i32 {
  const worn: Partial<Record<Slot, string>> = { head: "hat" };
  drop(worn, "head");
  return worn.head === undefined ? 1 : 0;
}
