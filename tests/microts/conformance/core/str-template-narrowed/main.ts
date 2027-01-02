// The text of a value that can be absent, after a test that control flow or a call follows.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Box {
  s?: string;
}

function tested(s: string | null, n?: i32): string {
  if (s === null) return "-";
  return n === undefined ? `<${s}>` : `<${s}>` + n + String(n);
}

export function case_tested_parameter(): string[] {
  return [tested("a"), tested("b", 3), tested(null)];
}

export function case_popped(): string[] {
  const stack = ["p", "q"];
  const out: string[] = [];
  for (let i: i32 = 0; i < 3; i++) {
    const top = stack.pop();
    out.push(top === undefined ? `${top}` : `</${top}>`);
  }
  return out;
}

export function case_loop_binding(): string {
  const xs: readonly (string | null)[] = ["f", null, "g"];
  let out = "";
  for (const x of xs) {
    if (x === null) continue;
    out += `${x};`;
  }
  return out;
}

function cleared(s: string | undefined): string {
  const clear = (): string => {
    s = undefined;
    return "";
  };
  if (s === undefined) return "none";
  clear();
  return `<${s}>`;
}

export function case_assigned_by_a_call(): string {
  return cleared("c");
}

function empty(box: Box): void {
  box.s = undefined;
}

function emptied(box: Box): string {
  if (box.s === undefined) return "none";
  empty(box);
  return `<${box.s}>`;
}

export function case_property_written_by_a_call(): string {
  return emptied({ s: "d" });
}

const isText = (x: string | undefined): x is string => true;

function claimed(s: string | undefined): string {
  return isText(s) ? `<${s}>` : "none";
}

export function case_predicate_that_is_wrong(): string[] {
  return [claimed("e"), claimed(undefined)];
}
