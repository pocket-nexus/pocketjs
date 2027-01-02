// `splice` at every kind of position, with and without its result: behind the end, negative, a negative count, and a position taken before the array changed.
import type { i32 } from "@pocketjs/framework/solid/std";
interface Item { name: string; n: i32 }
const state: i32[] = [1, 2, 3, 4];
const names: string[] = ["a", "b", "c"];
const starts: i32[] = [-2147483648, -5, -4, -1, 0, 2, 4, 5, 2147483647];
function fresh(): i32[] { return [1, 2, 3, 4]; }
export function case_remove_one(): string[] {
  const out: string[] = [];
  for (const at of starts) { const xs = fresh(); xs.splice(at, 1); out.push(xs.join("")); }
  return out;
}
export function case_remove_count(): string[] {
  const out: string[] = [];
  for (const at of starts) for (const count of starts) { const xs = fresh(); xs.splice(at, count); out.push(xs.join("")); }
  return out;
}
export function case_remove_rest(): string[] {
  const out: string[] = [];
  for (const at of starts) { const xs = fresh(); xs.splice(at); out.push(xs.join("")); }
  return out;
}
export function case_insert_one(): string[] {
  const out: string[] = [];
  for (const at of starts) { const xs = fresh(); xs.splice(at, 0, 9); out.push(xs.join("")); }
  return out;
}
export function case_insert_many(): string[] {
  const out: string[] = [];
  for (const at of starts) for (const count of starts) { const xs = fresh(); xs.splice(at, count, 7, 8, 9); out.push(xs.join("")); }
  return out;
}
export function case_replace_with_result(): string[] {
  const out: string[] = [];
  for (const at of starts) { const xs = fresh(); const gone = xs.splice(at, 2, 7, 8, 9); out.push(xs.join("") + "/" + gone.join("")); }
  return out;
}
export function case_own_elements(): string[] {
  const all = [...names];
  all.splice(1, 1);
  all.splice(-1, 0, all[0]!);
  all.splice(0, 1, "x", all[1]! + "y");
  all.splice(all.length, 0, "end");
  all.splice(all.length, 0, "p", "q", "r", "s", "t");
  return all;
}
export function case_objects(): string {
  const items: Item[] = [{ name: "a", n: 1 }, { name: "b", n: 2 }, { name: "c", n: 3 }];
  items.splice(1, 1);
  items.splice(1, 0, { name: "d", n: items.length });
  items.splice(-1, 1, { name: "e", n: 5 }, { name: "f", n: 6 });
  return items.map((item) => `${item.name}${item.n}`).join(",");
}
function bump(): i32 { state.push(state.length); return state.length; }
export function case_position_before_change(): i32[] {
  const at = state.length;
  bump();
  state.splice(at, 0, 77);
  const end = state.length;
  state.splice(end, 0, bump());
  state.splice(state.length, 0, bump(), bump());
  return [...state];
}
export function case_length_used_twice(): i32[] {
  const xs = fresh();
  const n = xs.length;
  xs.splice(n, 0, 5, 6);
  xs.push(n);
  return xs;
}
