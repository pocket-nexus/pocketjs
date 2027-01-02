import type { i32 } from "@pocketjs/framework/solid/std";

interface Slot {
  item: string;
  count: i32;
}

export function case_strings(): string[][] {
  const names: string[] = ["a", "b", "c"];
  return [names.with(0, "x"), names.with(-1, "z"), names];
}

export function case_object_element(): Slot[][] {
  const slots: Slot[] = [
    { item: "rope", count: 1 },
    { item: "torch", count: 4 },
  ];
  const used = slots.with(1, { item: "torch", count: 3 });
  return [slots, used];
}

export let board: i32[] = [0, 0, 0];
export const probes = ["board"];

export function case_state_update(): void {
  board = board.with(1, 5);
  board = board.with(2, board[1]! + 1);
}

export function case_chained(): i32[] {
  return board.with(0, 1).with(1, 2);
}
