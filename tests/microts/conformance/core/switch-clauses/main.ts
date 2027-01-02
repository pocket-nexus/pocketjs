// Variables of clauses, and the order in which the clauses are tested and run.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_scoped_twice(): string {
  const f = (k: i32): string => {
    switch (k) {
      case 0: {
        const s = "zero";
        return s;
      }
      case 1: {
        const s = "one";
        return s;
      }
      default: {
        const s = `n${k}`;
        return s;
      }
    }
  };
  return f(0) + f(1) + f(2);
}

export function case_in_loop(): i32 {
  let t: i32 = 0;
  for (let i: i32 = 0; i < 4; i++) {
    switch (i % 2) { case 0: const even = i * 10; t += even; break; default: const odd = i; t += odd; }
  }
  return t;
}

export function case_subject_changed(): string {
  let n: i32 = 1;
  let s = "";
  switch (n) {
    case 1: n = 2; s += "a";
    case 2: s += n; break;
    case 3: s += "c";
  }
  return s;
}

export function case_tests_run_in_order(): string {
  const log: string[] = [];
  const t = (n: i32): i32 => { log.push(`${n}`); return n; };
  switch (2 as i32) {
    case t(1): log.push("one"); break;
    case t(2): log.push("two"); break;
    case t(3): log.push("three");
  }
  return log.join();
}

export function case_union_falls(): string[] {
  type U = { k: "a"; n: i32 } | { k: "b"; n: i32 } | { k: "c"; s: string };
  const f = (u: U): string => { switch (u.k) {
    case "a":
    case "b": return `${u.n}`;
    case "c": return u.s;
  } };
  return [f({ k: "a", n: 1 }), f({ k: "b", n: 2 }), f({ k: "c", s: "z" })];
}
