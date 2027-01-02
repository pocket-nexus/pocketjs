// Texts that are built in a loop, in the forms a program has for it. tests/microts/backend/allocations.test.ts
// runs the same functions with more turns and counts the allocations.
import type { i32 } from "@pocketjs/framework/solid/std";

const WORDS: string[] = ["ab", "c", ""];
const word = (i: i32): string => WORDS[i % 3]!;

function plus(turns: i32): i32 {
  let s = "";
  for (let i: i32 = 0; i < turns; i++) s = s + word(i) + i;
  return s.length;
}
export function case_plus(): i32 { return plus(100); }

function template(turns: i32): i32 {
  let s = "";
  for (let i: i32 = 0; i < turns; i++) s = `${s}<${word(i)}:${i}>`;
  return s.length;
}
export function case_template(): i32 { return template(100); }

function several(turns: i32): i32 {
  let s = "";
  for (let i: i32 = 0; i < turns; i++) {
    s += word(i) + "-" + i;
    s += `[${word(i + 1)}|${i}]`;
  }
  return s.length;
}
export function case_several(): i32 { return several(100); }

function joined(s: string, x: string): string {
  return s + x;
}
function parameter(turns: i32): i32 {
  let s = "";
  for (let i: i32 = 0; i < turns; i++) s = joined(s, word(i));
  return s.length;
}
export function case_parameter(): i32 { return parameter(100); }

interface Page { text: string; lines: i32 }
function field(turns: i32): i32 {
  const page: Page = { text: "", lines: 0 };
  for (let i: i32 = 0; i < turns; i++) {
    page.text = page.text + word(i) + ";";
    page.text += `${page.lines}`;
    page.lines += 1;
  }
  return page.text.length;
}
export function case_field(): i32 { return field(100); }

// A text that doubles has one allocation for a turn.
function doubled(turns: i32): i32 {
  let s = "ab";
  for (let i: i32 = 0; i < turns; i++) s = s + s;
  return s.length;
}
export function case_doubled(): i32 { return doubled(10); }

// The part behind the target writes it: the text in front is the one before the write.
let log = "";
function noted(): string {
  log += "w";
  return "x";
}
function written(turns: i32): i32 {
  log = "";
  for (let i: i32 = 0; i < turns; i++) log = log + noted();
  return log.length;
}
export function case_written(): i32 { return written(100); }

// A text that grows at its front is built anew.
function front(turns: i32): i32 {
  let s = "";
  for (let i: i32 = 0; i < turns; i++) s = word(i) + s;
  return s.length;
}
export function case_front(): i32 { return front(100); }
