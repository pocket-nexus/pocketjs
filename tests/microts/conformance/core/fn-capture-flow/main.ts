// Variables that functions capture after branches, loops and labels assigned them.
import type { i32 } from "@pocketjs/framework/solid/std";

type F = () => i32;

const keep: F[] = [];

export function case_switch_capture(): i32[] {
  const out: F[] = [];
  for (let i: i32 = 0; i < 3; i++) {
    let v: i32;
    switch (i) {
      case 0: v = 5; break;
      case 1: v = 6;
      default: v = i * 10;
    }
    const w = v;
    out.push(() => w);
  }
  return out.map((f) => f());
}

export function case_do_while_capture(): i32[] {
  const out: F[] = [];
  let i: i32 = 0;
  do {
    const k = i * i;
    out.push(() => k);
    i++;
  } while (i < 3);
  return out.map((f) => f());
}

export function case_labeled_capture(): i32[] {
  const out: F[] = [];
  outer: for (let i: i32 = 0; i < 4; i++) {
    for (let j: i32 = 0; j < 4; j++) {
      if (j === 2) continue outer;
      if (i === 2) break outer;
      const v = i * 10 + j;
      out.push(() => v);
    }
  }
  return out.map((f) => f());
}

export function case_throw_capture(): i32 {
  const mk = (n: i32): F => {
    let v = n;
    if (n < 0) throw new Error("neg");
    v += 1;
    const w = v;
    return () => w;
  };
  return mk(4)();
}

export function case_assigned_before_in_switch(): i32 {
  const mk = (k: i32): F => {
    let v: i32 = 0;
    switch (k) {
      case 1: v = 1; break;
      case 2: { v = 2; break; }
      default: v = 3;
    }
    return () => v;
  };
  return mk(1)() * 100 + mk(2)() * 10 + mk(9)();
}

export function case_assigned_before_in_do(): i32 {
  const mk = (k: i32): F => {
    let v: i32 = 0;
    do { v += k; } while (v < 10);
    return () => v;
  };
  return mk(4)();
}

export function case_assigned_in_labeled_block(): i32 {
  const mk = (k: i32): F => {
    let v: i32 = 0;
    done: {
      v = 1;
      if (k > 0) break done;
      v = 2;
    }
    return () => v;
  };
  return mk(0)() * 10 + mk(1)();
}

export function case_labeled_if(): i32 {
  const mk = (k: i32): F => {
    let v: i32 = 0;
    done: if (k > 0) {
      v = 1;
      if (k > 1) break done;
      v = 2;
    }
    return () => v;
  };
  return mk(0)() * 100 + mk(1)() * 10 + mk(2)();
}

export function case_for_without_parts(): i32 {
  const mk = (): F => {
    let v: i32 = 0;
    for (;;) { v++; if (v > 4) break; }
    return () => v;
  };
  return mk()();
}

export function case_and_or_assign(): i32 {
  const mk = (b: boolean): F => {
    let v: i32 = 0;
    if (b && (v = 5) > 3) v++;
    return () => v;
  };
  return mk(true)() * 10 + mk(false)();
}

export function case_coalesce_assign(): i32 {
  const mk = (b: i32 | undefined): F => {
    let v: i32 = 0;
    const w = b ?? (v = 8);
    return () => v + w;
  };
  return mk(undefined)() * 100 + mk(1)();
}

export function case_module_kept(): i32 {
  const n: i32 = 3;
  keep.push(() => n);
  keep.push(() => n + 1);
  let s: i32 = 0;
  for (const f of keep) s += f();
  return s;
}

export function case_tuple_of_functions(): i32 {
  const t: [F, (n: i32) => i32] = [() => 1, (n) => n * 2];
  return t[0]() + t[1](5);
}

export function case_option_of_function(): i32[] {
  const run = (f: F | undefined): i32 => f?.() ?? -1;
  return [run(() => 3), run(undefined)];
}

export function case_null_function(): i32[] {
  const run = (f: F | null): i32 => (f === null ? -1 : f());
  return [run(() => 3), run(null)];
}

export function case_record_of_functions(): i32 {
  const ops = { add: (a: i32, b: i32): i32 => a + b, mul: (a: i32, b: i32): i32 => a * b };
  return ops.add(2, 3) * ops.mul(2, 3);
}

export function case_choose_function(): i32[] {
  const pick = (b: boolean): ((n: i32) => i32) => (b ? (n) => n + 1 : (n) => n - 1);
  return [pick(true)(5), pick(false)(5)];
}

export function case_reassigned_function(): i32 {
  let f: F = () => 1;
  const a = f();
  f = () => 2;
  return a * 10 + f();
}

export function case_iife(): i32 {
  let n: i32 = 1;
  (() => { n = 9; })();
  return n + ((x: i32) => x * 2)(4);
}

export function case_while_capture(): i32[] {
  const out: F[] = [];
  let i: i32 = 0;
  while (i < 3) {
    const k = i;
    i++;
    if (k === 1) continue;
    out.push(() => k);
  }
  return out.map((f) => f());
}

export function case_recursive_closure_value(): i32 {
  const fact: (n: i32) => i32 = (n) => (n < 2 ? 1 : n * fact(n - 1));
  const fs = [fact];
  return fs[0]!(5);
}
