import { f64, type i32 } from "@pocketjs/framework/solid/std";

type Result = { status: "ok"; value: i32 } | { status: "error"; message: string };

type Node =
  | { kind: "text"; content: string; bold: boolean }
  | { kind: "image"; source: string; width: f64 }
  | { kind: "gap"; width: f64 };

const parse = (text: string): Result =>
  text === "" ? { status: "error", message: "empty" } : { status: "ok", value: text.length };

export function case_if_else(): string[] {
  const show = (result: Result): string => {
    if (result.status === "ok") {
      return `value ${result.value}`;
    } else {
      return `error ${result.message}`;
    }
  };
  return [show(parse("abc")), show(parse(""))];
}

export function case_early_return(): i32[] {
  const valueOr = (result: Result, fallback: i32): i32 => {
    if (result.status !== "ok") return fallback;
    return result.value;
  };
  return [valueOr(parse("ab"), -1), valueOr(parse(""), -1)];
}

export function case_ternary(): i32[] {
  return ["a", ""].map((text) => {
    const result = parse(text);
    return result.status === "ok" ? result.value : result.message.length * 100;
  });
}

export function case_common_property(): string {
  const nodes: Node[] = [
    { kind: "text", content: "hi", bold: true },
    { kind: "gap", width: 8 },
  ];
  return nodes.map((node) => node.kind).join(",");
}

export function case_logical_guard(): boolean[] {
  const isBold = (node: Node): boolean => node.kind === "text" && node.bold;
  return [
    isBold({ kind: "text", content: "", bold: true }),
    isBold({ kind: "text", content: "", bold: false }),
    isBold({ kind: "gap", width: 1 }),
  ];
}

export function case_narrowed_to_two_members(): f64[] {
  const widthOf = (node: Node): f64 => {
    if (node.kind === "text") return f64(node.content.length * 8);
    return node.width;
  };
  return [
    widthOf({ kind: "text", content: "abc", bold: false }),
    widthOf({ kind: "image", source: "a.png", width: 12.5 }),
    widthOf({ kind: "gap", width: 2 }),
  ];
}

export function case_write_field_of_member(): Result {
  const result: Result = { status: "ok", value: 1 };
  if (result.status === "ok") result.value += 41;
  return result;
}

export function case_reassigned_variable(): Result[] {
  const seen: Result[] = [];
  let state: Result = { status: "error", message: "start" };
  seen.push(state);
  state = { status: "ok", value: 3 };
  seen.push(state);
  state = state.value > 2 ? { status: "error", message: "large" } : state;
  seen.push(state);
  return seen;
}

export function case_common_field_of_two_members(): f64 {
  const nodes: Node[] = [
    { kind: "image", source: "x", width: 3 },
    { kind: "text", content: "skipped", bold: false },
    { kind: "gap", width: 4 },
  ];
  let total: f64 = 0;
  for (const node of nodes) if (node.kind === "image" || node.kind === "gap") total += node.width;
  return total;
}
