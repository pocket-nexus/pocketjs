// An argument replaces the variable or the field the receiver came from. The method runs on the value the
// receiver had when it was evaluated.
import type { i32 } from "@pocketjs/framework/solid/std";
import { equals } from "@pocketjs/framework/solid/std";

export function case_concat(): string {
  let s = ["a"];
  return s.concat(((s = ["z"]), ["b"])).join();
}

export function case_slice(): string {
  let s = ["a", "b"];
  return s.slice(((s = ["z", "y"]), 1)).join();
}

export function case_index_of(): i32 {
  let s = ["a", "b"];
  return s.indexOf(((s = ["b"]), "b"));
}

export function case_includes(): boolean {
  let s = ["a", "b"];
  return s.includes(((s = ["z"]), "b"));
}

export function case_join(): string {
  let s = ["a", "b"];
  return s.join(((s = ["z"]), "-"));
}

export function case_with(): string {
  let s = ["a", "b"];
  return s.with(((s = ["z"]), 0), "q").join();
}

export function case_equals(): boolean {
  let s = ["a"];
  return equals(s, ((s = ["b"]), s));
}

export function case_field_concat(): i32[] {
  const o: { list: i32[] } = { list: [1] };
  return o.list.concat(((o.list = [5]), [2]));
}

export function case_field_slice(): i32[] {
  const o: { list: i32[] } = { list: [1, 2] };
  return o.list.slice(((o.list = [5, 6]), 1));
}

let recent: i32[] = [1, 2, 3];

const grow = (): i32 => {
  recent = [...recent, 7].slice(-5);
  return recent.length;
};

export function case_replaced_by_call(): i32[] {
  return recent.slice(grow() - 2);
}

// The receiver is grown, not replaced: the method sees the new length.
export function case_fill_pushed(): i32[] {
  const s: i32[] = [1, 2];
  return s.fill((s.push(4), 7));
}

// The receiver is the value of an assignment.
export function case_assigned_index(): i32 {
  let x: i32[] = [1, 2];
  return (x = [3, 4])[((x = [5, 6]), 0)]!;
}

export function case_assigned_at(): i32 {
  let x: i32[] = [1, 2];
  return (x = [3, 4]).at(((x = [5, 6]), 0)) ?? 0;
}

export function case_assigned_map(): string {
  let x: i32[] = [1, 2];
  return (x = [3, 4])
    .map((v) => {
      x = [9];
      return v;
    })
    .join();
}

export function case_assigned_field(): i32 {
  const o: { list: i32[] } = { list: [1, 2] };
  return (o.list = [3, 4])[((o.list = [5, 6]), 0)]!;
}

export function case_assigned_when_absent(): i32 {
  let x: i32[] | undefined;
  return (x ??= [3, 4])[((x = [8]), 0)]!;
}
