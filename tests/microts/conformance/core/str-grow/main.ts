// Texts that are added to: the target among the parts, parts whose evaluation writes the target, templates inside templates, and choices of which one side is empty.
import type { i32 } from "@pocketjs/framework/solid/std";
interface Log { text: string; n: i32 }
const log: Log = { text: "", n: 0 };
function mark(s: string): string { log.text += s; log.n++; return `<${log.text}>`; }
export function case_self(): string[] {
  let a = "ab"; a = a + a;
  let b = "ab"; b = b + "-" + b + b.length;
  let c = "ab"; c = "x" + c;
  let d = "ab"; d = d + ""; d = `${d}${d}`;
  let e = ""; e = e + 1 + 2 + true;
  return [a, b, c, d, e];
}
export function case_halves(): i32[] {
  const pair = "\u{1f600}";
  let s = "a"; s = s + pair[0]!; s = s + "b" + pair[1]!; s += pair[1]! + pair[0]!; s += `${pair[1]}x${pair[0]}`;
  let t = "\ud83d"; t = t + "x\ude00"; t += "y" + "\ud83d" + "x";
  return [s.length, t.length];
}
export function case_calls_write_the_target(): string[] {
  log.text = "s"; log.text = log.text + mark("1");
  const first = log.text;
  log.text = log.text + log.n + mark("2") + log.n;
  const second = log.text;
  log.text += `${log.n}:${mark("3")}:${log.n}`;
  log.text += log.text + `${log.text.length}`;
  return [first, second, log.text];
}
export function case_nested(): string[] {
  let n: i32 = 1;
  const next = (): i32 => { n *= 2; return n; };
  let s = "";
  s += `${n}${`[${n}-${next()}]`}${n}`;
  s += `${`${n}`}${next()}${`${n}`}`;
  s = s + `${next()}` + `${n}`;
  return [s];
}
export function case_many_parts(): string {
  let s = "p";
  const a: i32 = 1, b: i32 = 2, c: i32 = 3;
  s = s + a + "," + b + "," + c + "," + a + "," + b + "," + c + "," + `${a};${b};${c};${a};${b};${c}` + "," + a + b + c;
  s += `${a};${b};${c};${a};${b};${c}` + `${a}.${b}.${c}.${a}.${b}.${c}`;
  return s;
}
export function case_elements(): string[] {
  const lines = ["a", "b"];
  let i: i32 = 0;
  lines[i] = lines[i]! + lines[1]! + i;
  lines[1] = lines[1]! + "z";
  lines[1] += `${lines[0]}!`;
  return lines;
}
export function case_choices(): string[] {
  const out: string[] = [];
  for (let n: i32 = 0; n < 4; n++) {
    let s = "";
    s += n === 0 ? "none" : n === 1 ? "" : `many ${n}`;
    s += n > 1 ? ` of ${s.length}` : "";
    const names = ["x", "y"];
    s += n < 2 ? names[n]! : "-";
    switch (n) { case 0: s = s + "zero"; break; case 1: s = s + `${n}!`; break; default: s = s + s; }
    out.push(s);
  }
  return out;
}
