import type { i32 } from "@pocketjs/framework/solid/std";

export function case_pad_start(): string[] {
  return ["7".padStart(3, "0"), "1234".padStart(3, "0"), "x".padStart(4), "x".padStart(6, "ab")];
}

export function case_pad_end(): string[] {
  return ["7".padEnd(3, "."), "1234".padEnd(3, "."), "x".padEnd(4), "x".padEnd(6, "ab")];
}

export function case_pad_with_empty_filler(): string[] {
  return ["x".padStart(5, ""), "x".padEnd(5, "")];
}

export function case_pad_counts_utf16_units(): string[] {
  return ["掌".padStart(3, "上"), "😀".padEnd(4, "!"), "é".padStart(2, "-")];
}

export function case_repeat(): string[] {
  return ["ab".repeat(3), "ab".repeat(1), "ab".repeat(0), "".repeat(5), "😀".repeat(2)];
}

export function case_clock(): string {
  const two = (n: i32): string => `${n}`.padStart(2, "0");
  const hours: i32 = 9;
  const minutes: i32 = 5;
  const seconds: i32 = 42;
  return `${two(hours)}:${two(minutes)}:${two(seconds)}`;
}

export function case_progress_bar(): string[] {
  const bar = (done: i32): string => "#".repeat(done).padEnd(5, ".");
  return [bar(0), bar(3), bar(5)];
}

export function case_table(): string {
  const names: string[] = ["hp", "attack"];
  const values: i32[] = [12, 7];
  let out = "";
  for (let i: i32 = 0; i < names.length; i++) {
    out += `${(names[i] ?? "").padEnd(8)}${String(values[i] ?? 0).padStart(4)}\n`;
  }
  return out;
}
