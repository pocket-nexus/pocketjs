// An object is stored in one of its own fields or arrays. The write belongs to the object it stores.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Node {
  n: i32;
  next?: Node;
  items: Node[];
}

const make = (n: i32): Node => ({ n, items: [] });

export function case_field(): i32 {
  const node = make(1);
  node.next = node; // @error MT7030 "`node`"
  return node.next.next?.n ?? 0;
}

const nodes: Node[] = [make(1)];

export function case_when_absent(): i32 {
  nodes[0]!.next ??= nodes[0]!; // @error MT7030 "`nodes[0]`"
  return nodes[0]!.next!.next?.n ?? 0;
}

export function case_element(): i32 {
  const node = make(1);
  node.items.push(make(2));
  node.items[0] = node; // @error MT7030 "`node.items`"
  return node.items[0]!.items[0]!.n;
}

class Link {
  next: Link | undefined = undefined;

  close(): void {
    this.next = this;
  }
}

export function case_method(): boolean {
  const link = new Link();
  link.close(); // @error MT7030 "`link.next.next`"
  return link.next?.next !== undefined;
}

// Two objects that hold each other.
export function case_two_objects(): i32 {
  const inner = make(1);
  const outer = make(2);
  outer.next = inner;
  inner.next = outer; // @error MT7030
  return inner.next.next?.next?.n ?? 0;
}
