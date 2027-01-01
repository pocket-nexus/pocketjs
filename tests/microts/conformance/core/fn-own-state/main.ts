// A stored closure is the only user of the variable it writes.
import type { i32 } from "@pocketjs/framework/solid/std";

function counter(start: i32): () => i32 {
  let count = start;
  return () => {
    count += 1;
    return count;
  };
}

export function case_counts(): i32[] {
  const next = counter(0);
  return [next(), next(), next()];
}

export function case_two_counters(): i32[] {
  const a = counter(0);
  const b = counter(100);
  a();
  return [a(), b(), a()];
}

export function case_in_a_field(): i32[] {
  const source: { name: string; next: () => i32 } = { name: "ids", next: counter(7) };
  return [source.next(), source.next()];
}

export function case_history(): string[] {
  const recorder = (): ((text: string) => i32) => {
    const lines: string[] = [];
    return (text) => {
      lines.push(text);
      return lines.join("").length;
    };
  };
  const record = recorder();
  return [`${record("ab")}`, `${record("c")}`, `${record("")}`];
}

// Both names are the one closure, so each call sees the state the other name left.
export function case_called_through_two_names(): i32[] {
  const next = counter(0);
  const same = next;
  return [same(), next(), same(), next()];
}
