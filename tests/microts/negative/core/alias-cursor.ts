// A variable walks a linked list and writes its last node.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Link {
  value: i32;
  next?: Link;
}

export function case_append_to_a_list(): Link {
  const head: Link = { value: 1, next: { value: 2 } };
  let at = head;
  while (at.next !== undefined) at = at.next;
  at.next = { value: 3 }; // @error MT7030
  return head;
}
