import type { i32 } from "@pocketjs/framework/solid/std";

const yes: boolean = true;
const no: boolean = false;

export function case_truth_table(): boolean[] {
  return [yes && yes, yes && no, no && yes, yes || no, no || yes, no || no, !yes, !no];
}

export function case_precedence(): boolean[] {
  return [yes || (no && no), (yes || no) && no, !no && yes, !(no || yes)];
}

export function case_short_circuit(): string[] {
  const trace: string[] = [];
  const note = (name: string, value: boolean): boolean => {
    trace.push(name);
    return value;
  };
  const a = note("a", false) && note("b", true);
  const b = note("c", true) || note("d", false);
  const c = note("e", true) && note("f", false);
  trace.push(`${a} ${b} ${c}`);
  return trace;
}

export function case_boolean_equality(): boolean[] {
  const same = (a: boolean, b: boolean): boolean => a === b;
  const exclusive = (a: boolean, b: boolean): boolean => a !== b;
  return [same(yes, yes), same(yes, no), exclusive(yes, no), exclusive(no, no)];
}

export function case_from_comparison(): boolean {
  const width: i32 = 480;
  const height: i32 = 272;
  const landscape = width > height;
  const large = width * height > 200000;
  return landscape && !large;
}

export function case_toggle(): boolean[] {
  const states: boolean[] = [];
  let on = false;
  for (let i: i32 = 0; i < 4; i++) {
    on = !on;
    states.push(on);
  }
  return states;
}

export function case_double_negation(): boolean[] {
  return [!!yes, !!no];
}
