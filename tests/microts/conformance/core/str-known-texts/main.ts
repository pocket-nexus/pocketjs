// Variables that hold texts the program knows: those that are only read, and those that are moved, written in place, captured or compared.
import type { i32 } from "@pocketjs/framework/solid/std";
interface Box { label: string }
function len(s: string): i32 { return s.length; }
function keep(box: Box, s: string): void { box.label = s; }
export function case_read(): string[] {
  const out: string[] = [];
  for (let n: i32 = 0; n < 3; n++) {
    const kind = n === 0 ? "zero" : n === 1 ? "one" : "\ud83d";
    let size = ""; if (n > 1) size = "big";
    out.push(`${kind.length}${size}${len(kind)}${kind === "one"}${size === ""}`);
  }
  return out;
}
export function case_moved(): string[] {
  const c = [1, 2].length === 2 ? "a" : "b";
  let d = "x"; if (c === "a") d = "y";
  const box: Box = { label: c };
  keep(box, d);
  box.label += d;
  return [c, d, box.label];
}
export function case_changed(): string[] {
  let s = "a"; const before = s; s += "b";
  let t = "q"; for (let i: i32 = 0; i < 2; i++) { if (t === "q") t = "r"; else t = "s"; }
  let u = "m"; const held = u; u = "n";
  const list = ["m", "n"];
  return [before, s, t, held, u, `${list.indexOf(held)}`, `${list.includes(u)}`];
}
export function case_best(): string {
  const names = ["b", "a"];
  let best = "zz";
  for (const n of names) if (n < best) best = n;
  const label = best === "a" ? "first" : "other";
  switch (label) { case "first": return label + best; default: return best; }
}
export function case_closure(): string[] {
  const sep = "-"; const join = (a: string, b: string): string => a + sep + b;
  const xs = ["p", "q"].map((x) => x + sep);
  return [join("a", "b"), ...xs, sep];
}
