// The function of a place is kept while the place gets its next one. A function has no empty value.
import type { i32 } from "@pocketjs/framework/solid/std";

type Act = (n: i32) => i32;

interface Key { act: Act; label: string }

const adds = (by: i32, tags: string[]): Act => (n) => n + by + tags.length;
const key = (): Key => ({ act: adds(1, ["a"]), label: "k" });
const shared: Key = key();

export function case_field(): i32[] {
  const k = key();
  const old = k.act;
  k.act = adds(10, []);
  return [old(1), k.act(1)];
}

export function case_between(): string {
  const k = key();
  const old = k.act;
  k.label += "!";
  const n = old(5);
  k.act = adds(n, [k.label]);
  return `${k.label}${old(0)},${k.act(0)}`;
}

export function case_next_uses_old_value(): i32 {
  const k = key();
  const old = k.act;
  k.act = adds(old(3), ["x"]);
  return old(0) * 100 + k.act(0);
}

export function case_element(): i32[] {
  const ks: Act[] = [adds(1, []), adds(2, ["b"])];
  const old = ks[1]!;
  ks[1] = adds(7, []);
  return [old(0), ks[1]!(0), ks.length];
}

export function case_module(): i32[] {
  const old = shared.act;
  shared.act = adds(20, []);
  const r = [old(0), shared.act(0)];
  shared.act = old;
  return [...r, shared.act(0)];
}

export function case_returned(): i32 {
  const put = (k: Key, next: Act): Act => {
    const old = k.act;
    k.act = next;
    return old;
  };
  const k = key();
  const first = put(k, adds(30, []));
  return first(0) + k.act(0);
}

export function case_exchanged(): i32[] {
  const a = key();
  const b: Key = { act: adds(50, []), label: "b" };
  const t = a.act;
  a.act = b.act;
  b.act = t;
  return [a.act(0), b.act(0)];
}

export function case_in_loop(): i32 {
  const k = key();
  const past: Act[] = [];
  for (let i: i32 = 0; i < 3; i++) {
    const old = k.act;
    k.act = adds(i * 10, []);
    past.push(old);
  }
  let s: i32 = 0;
  for (const act of past) s = s * 100 + act(0);
  return s;
}

export function case_method(): i32 {
  const d = new Dial();
  const old = d.replace(adds(3, []));
  return old(0) * 10 + d.run(0);
}

class Dial {
  private act: Act = adds(2, []);

  replace(next: Act): Act {
    const old = this.act;
    this.act = next;
    return old;
  }

  run(n: i32): i32 {
    return this.act(n);
  }
}
