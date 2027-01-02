// A write below a tested place changes the value that the place holds.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

type State = { kind: "idle"; waits: i32 } | { kind: "run"; speed: f64; path: i32[]; to: { x: i32 } | null } | { kind: "done" };

interface Actor {
  state: State;
  held: i32[] | undefined;
  pair: [i32, string] | null;
  count?: i32;
}

const actor = (state: State): Actor => ({ state, held: undefined, pair: null });

const step = (a: Actor): void => {
  switch (a.state.kind) {
    case "idle": a.state.waits--; if (a.state.waits === 0) a.state = { kind: "run", speed: 1, path: [1], to: null }; break;
    case "run": a.state.speed *= 2; a.state.path.push(a.state.path.length * 10); if (a.state.to) a.state.to.x++; else a.state.to = { x: 5 }; if (a.state.path.length > 3) a.state = { kind: "done" }; break;
    case "done": break;
  }
};

export function case_steps(): State[] {
  const a = actor({ kind: "idle", waits: 2 });
  const out: State[] = [];
  for (let i: i32 = 0; i < 4; i++) {
    step(a);
    if (i > 1) {
      const s = a.state;
      out.push(s.kind === "run" ? { ...s, path: [...s.path], to: s.to === null ? null : { ...s.to } } : s.kind === "idle" ? { ...s } : { kind: "done" });
    }
  }
  return out;
}

export function case_done(): string {
  const a = actor({ kind: "idle", waits: 1 });
  for (let i: i32 = 0; i < 9; i++) step(a);
  return a.state.kind;
}

export function case_optional_array(): i32[] {
  const a = actor({ kind: "done" });
  if (a.held === undefined) a.held = [1];
  a.held.push(2);
  if (a.held) a.held[0] = 7;
  return a.held;
}

export function case_optional_tuple(): string {
  const a = actor({ kind: "done" });
  a.pair = [1, "a"];
  if (a.pair !== null) { a.pair[0] += 4; a.pair[1] += "b"; }
  return `${a.pair[0]}${a.pair[1]}`;
}

export function case_optional_number(): i32[] {
  const a = actor({ kind: "done" });
  const f = (): void => { if (a.count !== undefined) a.count += 2; else a.count = 1; };
  f();
  const first = a.count ?? -1;
  f();
  return [first, a.count ?? -1];
}

export function case_local_union(): f64 {
  let s: State = { kind: "run", speed: 2, path: [], to: { x: 1 } };
  if (s.kind === "run") { s.speed += 1; if (s.to !== null) s.to.x = 9; }
  const before = s.kind === "run" && s.to ? s.speed + 100 : 0;
  s = { kind: "done" };
  return before;
}

export function case_elements(): i32 {
  const xs: State[] = [{ kind: "idle", waits: 3 }, { kind: "done" }];
  for (const s of xs) if (s.kind === "idle") s.waits *= 2;
  const s = xs[0]!;
  return s.kind === "idle" ? s.waits : -1;
}

export function case_returned_narrowed(): i32 {
  const own = (a: Actor): i32[] | undefined => (a.state.kind === "run" ? a.state.path : undefined);
  const a = actor({ kind: "run", speed: 0, path: [4], to: null });
  own(a)?.push(5);
  return own(a)?.length ?? 0;
}
