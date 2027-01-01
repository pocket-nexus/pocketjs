import type { i32 } from "@pocketjs/framework/solid/std";

export function case_updates_a_local(): i32 {
  let count: i32 = 0;
  const increment = (): void => {
    count += 1;
  };
  increment();
  increment();
  increment();
  return count;
}

export function case_reads_the_latest_value(): i32[] {
  let value: i32 = 1;
  const read = (): i32 => value * 10;
  const first = read();
  value = 2;
  return [first, read()];
}

export function case_writes_an_array(): string[] {
  const log: string[] = [];
  const note = (text: string): void => {
    log.push(`${log.length}:${text}`);
  };
  note("a");
  note("b");
  return log;
}

export function case_writes_an_object(): { x: i32; y: i32 } {
  const cursor: { x: i32; y: i32 } = { x: 0, y: 0 };
  const move = (dx: i32, dy: i32): void => {
    cursor.x += dx;
    cursor.y += dy;
  };
  move(1, 2);
  move(3, -1);
  return cursor;
}

export function case_helpers_share_a_local(): i32[] {
  const stack: i32[] = [];
  let pushes: i32 = 0;
  const push = (value: i32): void => {
    stack.push(value);
    pushes++;
  };
  const pop = (): i32 => stack.pop() ?? -1;
  push(1);
  push(2);
  const top = pop();
  push(3);
  return [top, pop(), pop(), pop(), pushes];
}

export function case_helper_calls_helper(): i32[] {
  const out: i32[] = [];
  const add = (value: i32): void => {
    out.push(value);
  };
  const addPair = (value: i32): void => {
    add(value);
    add(-value);
  };
  addPair(1);
  addPair(2);
  return out;
}

export function case_function_declaration(): string {
  let text = "";
  function write(part: string): void {
    text += part;
  }
  write("a");
  write("b");
  return text;
}

export function case_used_before_its_declaration(): i32 {
  const result = square(7);
  function square(n: i32): i32 {
    return n * n;
  }
  return result;
}

export function case_called_in_a_loop(): i32[] {
  let position: i32 = 0;
  const source = "a1b22";
  const next = (): string => source.charAt(position++);
  const codes: i32[] = [];
  while (position < source.length) codes.push(next().charCodeAt(0));
  return codes;
}

export function case_writes_while_passed_a_value(): i32 {
  let total: i32 = 0;
  const add = (amount: i32): i32 => {
    total += amount;
    return total;
  };
  return add(add(1) + total) + total;
}

export function case_parser(): i32 {
  const text = "2*(3+4)*5";
  let at: i32 = 0;
  const factor = (): i32 => {
    if (text.charAt(at) === "(") {
      at++;
      const inner = sum();
      at++;
      return inner;
    }
    const digit: i32 = text.charCodeAt(at) - 48;
    at++;
    return digit;
  };
  const product = (): i32 => {
    let value = factor();
    while (text.charAt(at) === "*") {
      at++;
      value *= factor();
    }
    return value;
  };
  const sum = (): i32 => {
    let value = product();
    while (text.charAt(at) === "+") {
      at++;
      value += product();
    }
    return value;
  };
  return sum();
}
