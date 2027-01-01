// A closure that counts its calls is called through a local and through a field.
import type { i32 } from "@pocketjs/framework/solid/std";

function counter(start: i32): () => i32 {
  let count = start;
  return () => {
    count += 1;
    return count;
  };
}

export function case_called_through_two_names(): i32[] {
  const next = counter(0);
  const source: { next: () => i32 } = { next };
  const first = next(); // @error MT7030
  return [first, source.next()];
}
