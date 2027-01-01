// Objects change places; each object is in one place again before one of them is written.
import { idiv, type i32 } from "@pocketjs/framework/solid/std";

interface Job {
  name: string;
  priority: i32;
}

const jobs = (): Job[] => [
  { name: "a", priority: 3 },
  { name: "b", priority: 1 },
  { name: "c", priority: 2 },
];

export function case_swap_then_write(): Job[] {
  const list = jobs();
  const first = list[0]!;
  list[0] = list[1]!;
  list[1] = first;
  list[0]!.priority = 10;
  list[1]!.priority = 30;
  return list;
}

function swap(list: Job[], a: i32, b: i32): void {
  const held = list[a]!;
  list[a] = list[b]!;
  list[b] = held;
}

export function case_swap_in_a_function(): Job[] {
  const list = jobs();
  swap(list, 0, 2);
  swap(list, 1, 1);
  list[0]!.name += "!";
  return list;
}

export function case_destructuring_swap(): Job[] {
  const list = jobs();
  [list[0], list[2]] = [list[2]!, list[0]!];
  list[2]!.priority = 0;
  return list;
}

export function case_reverse_in_place(): string {
  const list = jobs();
  for (let i: i32 = 0, j: i32 = list.length - 1; i < j; i++, j--) swap(list, i, j);
  return list.map((job) => job.name).join("");
}

export function case_selection_sort(): string {
  const list = jobs();
  for (let i: i32 = 0; i < list.length; i++) {
    let least: i32 = i;
    for (let j: i32 = i + 1; j < list.length; j++) if (list[j]!.priority < list[least]!.priority) least = j;
    swap(list, i, least);
  }
  return list.map((job) => `${job.name}${job.priority}`).join(" ");
}

export function case_swap_rows(): i32[][] {
  const grid: i32[][] = [[1], [2, 3]];
  const top = grid[0]!;
  grid[0] = grid[1]!;
  grid[1] = top;
  grid[0]!.push(4);
  return grid;
}

export function case_swap_fields(): { front: Job[]; back: Job[] } {
  const buffers: { front: Job[]; back: Job[] } = { front: jobs(), back: [] };
  const front = buffers.front;
  buffers.front = buffers.back;
  buffers.back = front;
  buffers.front.push({ name: "new", priority: 0 });
  return buffers;
}

function siftUp(heap: Job[], start: i32): void {
  let at: i32 = start;
  while (at > 0) {
    const parent = idiv(at - 1, 2);
    if (heap[parent]!.priority <= heap[at]!.priority) return;
    swap(heap, parent, at);
    at = parent;
  }
}

export function case_heap_push(): string {
  const heap: Job[] = [];
  for (const priority of [5, 3, 8, 1]) {
    heap.push({ name: `p${priority}`, priority });
    siftUp(heap, heap.length - 1);
  }
  return heap.map((job) => job.name).join(" ");
}
