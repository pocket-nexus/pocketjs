// A later argument writes the variable or the object an earlier argument names. A scalar argument has the
// value it had when it was evaluated; an object argument shows the writes of the later ones.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Log {
  n: i32;
  lines: i32[];
}

const advance = (log: Log): i32 => {
  log.n++;
  log.lines.push(log.n);
  return log.n;
};
const show = (log: Log, k: i32): string => `${log.n}/${k}/${log.lines.length}`;
const showTwo = (a: Log, k: i32, b: Log): string => `${show(a, k)} ${show(b, k)}`;
const sumFrom = (xs: i32[], start: i32): i32 => {
  let total = start;
  for (const x of xs) total += x;
  return total;
};

let current: Log = { n: 10, lines: [] };
const renew = (): i32 => {
  current = { n: 50, lines: [1] };
  return 1;
};

export function case_object(): string {
  const log: Log = { n: 0, lines: [] };
  return show(log, advance(log));
}

export function case_part(): i32 {
  const log: Log = { n: 4, lines: [1] };
  return sumFrom(log.lines, advance(log));
}

export function case_several(): string {
  const a: Log = { n: 4, lines: [1] };
  const b: Log = { n: 5, lines: [] };
  return `${showTwo(a, advance(a), b)} ${showTwo(b, advance(a), a)}`;
}

export function case_local_replaced(): string {
  let log: Log = { n: 4, lines: [1] };
  return show(log, ((log = { n: 7, lines: [1, 2] }), 3));
}

export function case_module_variable_replaced(): string {
  return show(current, renew());
}

export function case_field_replaced(): string {
  const box: { log: Log } = { log: { n: 1, lines: [] } };
  return show(box.log, ((box.log = { n: 8, lines: [] }), 2));
}

export function case_element_removed(): string {
  const logs: Log[] = [{ n: 1, lines: [] }, { n: 2, lines: [] }];
  return show(logs[0]!, logs.shift()!.n);
}

export function case_index_changed(): string {
  const logs: Log[] = [{ n: 1, lines: [] }, { n: 2, lines: [] }];
  let i: i32 = 0;
  const first = show(logs[i]!, i++);
  return `${first} ${show(logs[i]!, advance(logs[i]!))}`;
}

class Counter {
  marks: i32[] = [1];

  total(a: i32, b: i32): i32 {
    return a * 100 + b * 10 + this.marks.length;
  }

  add(): i32 {
    return this.marks.push(1);
  }

  run(): i32 {
    return this.total(this.add(), this.add());
  }
}

export function case_receiver(): i32 {
  return new Counter().run();
}

// The arguments of a recursive descent parser move its position.
class Parser {
  at: i32 = 0;

  constructor(private words: string[]) {}

  next(): string {
    return this.words[this.at++] ?? "";
  }

  binary(left: string, op: string, right: string): string {
    return `(${left}${op}${right})${this.at}`;
  }

  expression(): string {
    return this.binary(this.next(), this.next(), this.next());
  }
}

export function case_parser(): string {
  return new Parser("1 + 2".split(" ")).expression();
}
