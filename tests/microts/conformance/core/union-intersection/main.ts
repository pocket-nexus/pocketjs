// An intersection with the tag selects members of a union.
import type { i32 } from "@pocketjs/framework/solid/std";

type Row = { kind: "line"; text: string } | { kind: "rule" } | { kind: "box"; n: i32 };

const textOf = (row: Row & { kind: "line" }): string => row.text;
const sizeOf = (row: Row & { kind: "line" | "box" }): i32 => (row.kind === "line" ? row.text.length : row.n);
const describe = (row: Row): string => (row.kind === "line" ? textOf(row) : "-");

export function case_one_member(): string[] {
  return [textOf({ kind: "line", text: "a" }), describe({ kind: "rule" }), describe({ kind: "line", text: "b" })];
}

export function case_two_members(): i32[] {
  return [sizeOf({ kind: "box", n: 4 }), sizeOf({ kind: "line", text: "abc" })];
}
