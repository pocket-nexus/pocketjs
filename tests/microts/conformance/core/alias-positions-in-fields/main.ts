// The position of an element is an integer in a field or in a module-level variable: a ring
// buffer and a stack give their elements away, and the caller writes them.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Job {
  id: i32;
  tags: string[];
}

class Ring<T> {
  private readonly slots: (T | null)[] = [];
  private head: i32 = 0;
  private count: i32 = 0;

  constructor(private readonly capacity: i32) {
    for (let i: i32 = 0; i < capacity; i++) this.slots.push(null);
  }

  put(value: T): boolean {
    if (this.count === this.capacity) return false;
    this.slots[(this.head + this.count) % this.capacity] = value;
    this.count++;
    return true;
  }

  take(): T | null {
    if (this.count === 0) return null;
    const value = this.slots[this.head]!;
    this.slots[this.head] = null;
    this.head = (this.head + 1) % this.capacity;
    this.count--;
    return value;
  }

  used(): i32 {
    let used: i32 = 0;
    for (const slot of this.slots) if (slot !== null) used++;
    return used;
  }
}

class Stack {
  readonly items: (Job | null)[] = [null, null, null];
  private depth: i32 = 0;

  push(job: Job): void {
    this.items[this.depth] = job;
    this.depth++;
  }

  /** The position changes between the two uses of the slot. */
  pop(): Job {
    const job = this.items[this.depth - 1]!;
    this.depth--;
    this.items[this.depth] = null;
    return job;
  }

  exchange(next: Job): Job {
    const top = this.depth - 1;
    const job = this.items[top]!;
    this.items[this.depth - 1] = next;
    return job;
  }
}

function job(id: i32): Job {
  return { id, tags: [] };
}

function show(value: Job | null): string {
  return value === null ? "-" : `${value.id}:${value.tags.join("+")}`;
}

export function case_ring(): string {
  const ring = new Ring<Job>(2);
  const out: string[] = [`${ring.put(job(1))}${ring.put(job(2))}${ring.put(job(3))}`];
  const first = ring.take()!;
  first.tags.push("first");
  out.push(show(first), `${ring.put(job(4))}`);
  for (let next = ring.take(); next !== null; next = ring.take()) {
    next.tags.push("next");
    out.push(show(next));
  }
  return `${out.join(" ")} ${ring.used()}`;
}

export function case_ring_of_strings(): i32 {
  const ring = new Ring<string>(3);
  ring.put("p");
  ring.put("qq");
  return (ring.take()?.length ?? 0) * 10 + ring.used();
}

export function case_stack(): string {
  const stack = new Stack();
  stack.push(job(1));
  stack.push(job(2));
  const old = stack.exchange(job(3));
  old.tags.push("old");
  const top = stack.pop();
  top.tags.push("top");
  return `${show(old)} ${show(top)} ${stack.items.map(show).join(",")}`;
}

const waiting: Job[] = [job(1), job(2), job(3)];
let cursor: i32 = 1;

function replaceCurrent(next: Job): Job {
  const current = waiting[cursor]!;
  waiting[cursor] = next;
  cursor = 0;
  return current;
}

export function case_module_variable(): string {
  const current = replaceCurrent(job(9));
  current.tags.push("gone");
  const again = replaceCurrent(job(8));
  again.tags.push("too");
  return `${show(current)} ${show(again)} ${waiting.map(show).join(",")} ${cursor}`;
}

/** The field has another value at the second use: the element stays, and it is one object with the result. */
function skip(line: { jobs: Job[]; at: i32 }): Job {
  const current = line.jobs[line.at]!;
  line.at++;
  line.jobs[line.at] = job(7);
  return current;
}

export function case_position_moves_on(): string {
  const line = { jobs: [job(1), job(2)], at: 0 as i32 };
  const current = skip(line);
  current.tags.push("seen");
  return line.jobs.map(show).join(",");
}
