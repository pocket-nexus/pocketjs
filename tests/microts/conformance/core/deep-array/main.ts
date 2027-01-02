// Arrays nested in the elements of arrays, built in a loop.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Item {
  v: i32;
  children: Item[];
}

export function case_one_child(): i32 {
  let item: Item = { v: 0, children: [] };
  for (let i: i32 = 1; i < 100000; i++) item = { v: i, children: [item] };
  return item.v;
}

export function case_child_between_others(): i32 {
  let item: Item = { v: 0, children: [] };
  for (let i: i32 = 1; i < 50000; i++) item = { v: i, children: [{ v: -i, children: [] }, item, { v: -i, children: [{ v: 1, children: [] }] }] };
  return item.children.length;
}

interface Section {
  title: string;
  parts?: Section[];
  next: Section | null;
}

// A cycle through an optional array and one through a link.
export function case_array_and_link(): string {
  let section: Section = { title: "end", next: null };
  for (let i: i32 = 0; i < 50000; i++) {
    section = i % 2 === 0 ? { title: `s${i}`, parts: [section], next: null } : { title: `s${i}`, parts: [], next: section };
  }
  return section.title;
}

type Doc = { kind: "group"; parts: Doc[] } | { kind: "wrap"; of: Doc };

// Every variant leads back to the union, and the smallest value has an empty array.
export function case_union_with_an_array_in_each_end(): i32 {
  let doc: Doc = { kind: "group", parts: [] };
  for (let i: i32 = 0; i < 50000; i++) doc = i % 3 === 0 ? { kind: "group", parts: [doc] } : { kind: "wrap", of: doc };
  let wraps: i32 = 0;
  while (doc.kind === "wrap") {
    wraps++;
    doc = doc.of;
  }
  return wraps;
}

interface Left {
  rights: Right[];
}

interface Right {
  name: string;
  lefts: Left[];
}

// An array of each type in the elements of the other.
export function case_arrays_in_turn(): i32 {
  let left: Left = { rights: [] };
  for (let i: i32 = 0; i < 50000; i++) left = { rights: [{ name: `r${i}`, lefts: [] }, { name: `q${i}`, lefts: [left] }] };
  return left.rights.length;
}
