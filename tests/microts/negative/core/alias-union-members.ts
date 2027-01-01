// A function that writes some members of a union gets an object of a union with more members.
import type { i32 } from "@pocketjs/framework/solid/std";

type Counted = { kind: "coin"; count: i32 } | { kind: "gem"; count: i32 };
type Item = Counted | { kind: "key" };

function add(item: Counted): void {
  item.count += 1;
}

export function case_narrowed(): i32 {
  const items: Item[] = [{ kind: "coin", count: 1 }, { kind: "key" }];
  const item = items[0]!;
  if (item.kind === "key") return 0;
  add(item); // @error MT7030
  return item.count;
}
