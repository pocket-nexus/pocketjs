// The last element moves to the slot of the removed one.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Bullet {
  id: i32;
  life: i32;
}

const bullets = (): Bullet[] => [
  { id: 1, life: 1 },
  { id: 2, life: 3 },
  { id: 3, life: 1 },
  { id: 4, life: 2 },
];

function removeAt(list: Bullet[], index: i32): void {
  const last = list.pop();
  if (last !== undefined && index < list.length) list[index] = last;
}

export function case_popped_element(): Bullet[] {
  const list = bullets();
  removeAt(list, 0);
  return list;
}

export function case_last_element_itself(): Bullet[] {
  const list = bullets();
  removeAt(list, 3);
  return list;
}

export function case_copied_then_popped(): Bullet[] {
  const list = bullets();
  list[1] = list[list.length - 1]!;
  list.pop();
  list[1]!.life = 50;
  return list;
}

export function case_sweep(): Bullet[] {
  const list = bullets();
  let i: i32 = 0;
  while (i < list.length) {
    list[i]!.life -= 1;
    if (list[i]!.life > 0) i++;
    else removeAt(list, i);
  }
  return list;
}

export function case_to_another_array(): Bullet[][] {
  const active = bullets();
  const free: Bullet[] = [];
  for (let i: i32 = active.length - 1; i >= 0; i--) {
    if (active[i]!.life > 1) continue;
    const taken = active.splice(i, 1)[0]!;
    taken.life = 0;
    free.push(taken);
  }
  return [active, free];
}

export function case_compacted(): Bullet[] {
  const list = bullets();
  let kept: i32 = 0;
  for (let i: i32 = 0; i < list.length; i++) {
    if (list[i]!.life > 1) {
      list[kept] = list[i]!;
      kept++;
    }
  }
  while (list.length > kept) list.pop();
  return list;
}
