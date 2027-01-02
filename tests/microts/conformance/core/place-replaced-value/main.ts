// The value of a place is kept while the place gets its next value. The type has no empty value.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

interface Idle { kind: "idle"; since: i32; notes: string[] }
interface Busy { kind: "busy"; job: string }

type Mode = Idle | Busy;

interface Machine { mode: Mode; log: string[] }

const describe = (m: Mode): string => (m.kind === "idle" ? `idle ${m.since} ${m.notes.join()}` : `busy ${m.job}`);
const machine: Machine = { mode: { kind: "idle", since: 1, notes: ["a"] }, log: [] };

export function case_field(): string[] {
  const m: Machine = { mode: { kind: "idle", since: 3, notes: ["x", "y"] }, log: [] };
  const old = m.mode;
  m.mode = { kind: "busy", job: "print" };
  return [describe(old), describe(m.mode)];
}

export function case_module(): string[] {
  const old = machine.mode;
  machine.mode = { kind: "busy", job: old.kind };
  return [describe(old), describe(machine.mode)];
}

export function case_returned(): string[] {
  const swap = (m: Machine, next: Mode): Mode => {
    const old = m.mode;
    m.mode = next;
    return old;
  };
  const m: Machine = { mode: { kind: "busy", job: "a" }, log: [] };
  const first = swap(m, { kind: "busy", job: "b" });
  const second = swap(m, { kind: "idle", since: 9, notes: [] });
  return [describe(first), describe(second), describe(m.mode)];
}

export function case_element(): string[] {
  const ms: Mode[] = [{ kind: "busy", job: "a" }, { kind: "busy", job: "b" }];
  const old = ms[1]!;
  ms[1] = { kind: "idle", since: 2, notes: [describe(old)] };
  return [describe(old), ...ms.map(describe)];
}

export function case_swapped(): string[] {
  const ms: Mode[] = [{ kind: "busy", job: "a" }, { kind: "busy", job: "b" }];
  const old = ms[0]!;
  ms[0] = ms[1]!;
  ms[1] = old;
  return ms.map(describe);
}

export function case_stored_elsewhere(): string[] {
  const past: Mode[] = [];
  const m: Machine = { mode: { kind: "busy", job: "a" }, log: [] };
  for (let i: i32 = 0; i < 3; i++) {
    const old = m.mode;
    m.mode = { kind: "busy", job: `j${i}` };
    past.push(old);
  }
  return [...past.map(describe), describe(m.mode)];
}

export function case_between(): string[] {
  const m: Machine = { mode: { kind: "busy", job: "a" }, log: [] };
  const old = m.mode;
  m.log.push(describe(old));
  const n = m.log.length;
  m.mode = { kind: "busy", job: `n${n}` };
  m.log.push(describe(old));
  return [...m.log, describe(m.mode)];
}

class Door {
  mode: Mode = { kind: "busy", job: "door" };

  take(next: Mode): Mode {
    const old = this.mode;
    this.mode = next;
    return old;
  }
}

export function case_method(): string[] {
  const d = new Door();
  const old = d.take({ kind: "idle", since: 1, notes: [] });
  return [describe(old), describe(d.mode)];
}

export function case_scalar_read(): i32 {
  const m: Machine = { mode: { kind: "idle", since: 3, notes: [] }, log: [] };
  const old = m.mode;
  m.mode = { kind: "busy", job: "x" };
  return old.kind === "idle" ? old.since : -1;
}
