// Arrays that other arrays are added to: spreads, loops that push each element, pushes of several, flatMap. The added array can be the target, or change while the parts are evaluated.
import type { i32 } from "@pocketjs/framework/solid/std";
interface P { name: string; tags: string[] }
const a: i32[] = [1, 2];
const words: string[] = ["x", "y"];
function grown(): i32[] { a.push(a.length + 1); return a; }
function copied(): i32[] { return a.slice(0, 2); }
export function case_spreads(): string[] {
  const t = [...a, 1, ...a];
  const u = [0, ...a, 7];
  const v = [...a, ...grown(), a.length, ...a];
  const w = [a.length, ...a, a.push(9), ...a];
  return [t, u, v, w].map((xs) => xs.join(""));
}
export function case_texts(): string[] { const more = [...words, "z", ...words, `${words.length}`]; more.push(...words); return more; }
export function case_objects(): string {
  const list: P[] = [{ name: "a", tags: ["1"] }, { name: "b", tags: [] }];
  const tags: string[] = [];
  for (const p of list) for (const tag of p.tags) tags.push(tag);
  for (const p of list) tags.push(p.name);
  const all = [...list.map((p) => p.name), ...tags];
  return all.join();
}
export function case_loops(): string[] {
  const xs: i32[] = [];
  for (const x of copied()) a.push(x);
  for (const x of a) xs.push(x);
  for (const x of xs.slice()) xs.push(x);
  for (const x of [5, 6, 7, 8, 9, 10] as i32[]) xs.push(x);
  for (const x of grown()) { xs.push(x); if (xs.length > 40) break; }
  let n: i32 = 0;
  for (const x of xs) { if (n++ > 3) break; xs.push(x); }
  return [xs.join(), a.join()];
}
export function case_flat_map(): string[] {
  const one = a.flatMap((x) => x > 1 ? [x, x * 2] : []);
  const two = words.flatMap((w, i) => i === 0 ? [w] : [w, w + w, "k", "l", "m", "n"]);
  const three = words.flatMap((w) => w.split(""));
  return [one.join(), two.join(), three.join()];
}
export function case_push_many(): string {
  const xs: i32[] = [1];
  xs.push(xs.length, xs.length, 3);
  xs.push(...xs);
  xs.push(...a, 5, ...xs);
  xs.unshift(...xs);
  return xs.join();
}
export function case_empty_target_element(): string[] {
  const rows: string[][] = [["a"]];
  const none: string[] = [];
  let k: i32 = 5;
  for (const x of none) rows[k]!.push(x);
  k = 0;
  for (const x of words) rows[k]!.push(x);
  return rows[0]!;
}
