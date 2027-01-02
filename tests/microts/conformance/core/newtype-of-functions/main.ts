// A newtype whose base has functions inside: an array, a tuple, an object and a function.
import type { i32 } from "@pocketjs/framework/solid/std";

type Get = () => i32;
type Handlers = Get[] & { readonly __newtype?: "Handlers" };
type Pair = [Get, string] & { readonly __newtype?: "Pair" };
type Apply = ((n: i32) => i32) & { readonly __newtype?: "Apply" };
type Table = Handlers[] & { readonly __newtype?: "Table" };

interface Panel {
  readonly title: string;
  readonly handlers: Handlers;
  apply?: Apply;
}

const total = (handlers: Handlers): i32 => {
  let sum: i32 = 0;
  for (const handler of handlers) sum = sum * 10 + handler();
  return sum;
};

export function case_elements(): string {
  const base: i32 = 4;
  const handlers: Handlers = [() => 1, () => base * 2];
  handlers.push(() => 5);
  const second = handlers[1]!;
  handlers[0] = () => 7;
  return `${handlers.length} ${total(handlers)} ${second()} ${handlers.map((handler) => handler() + 1).join(",")} ${handlers.at(-1)!()}`;
}

export function case_from_the_base(): string {
  const plain: Get[] = [() => 2, () => 3];
  const handlers: Handlers = plain;
  const back: Get[] = handlers;
  return `${total(handlers)} ${back.length} ${back[1]!()}`;
}

const made = (from: i32): Handlers => [() => from, () => from + 1];

export function case_returned(): i32[] {
  const last = made(3).pop();
  return [total(made(1)), total(made(6)), last === undefined ? 0 : last()];
}

export function case_own_state(): i32[] {
  let calls: i32 = 0;
  const handlers: Handlers = [() => ++calls];
  const tick = handlers[0]!;
  return [tick(), tick(), total(handlers)];
}

export function case_tuple(): string {
  const pair: Pair = [() => 9, "nine"];
  const [get, name] = pair;
  return `${get()} ${name} ${pair[0]()} ${pair.length}`;
}

export function case_function(): i32 {
  const step: i32 = 3;
  const stored: Apply[] = [(n) => n + step, (n) => n * step];
  let result: i32 = 1;
  for (const apply of stored) result = apply(result);
  return result;
}

const run = (panel: Panel, n: i32): string => `${panel.title}:${total(panel.handlers)}:${panel.apply?.(n) ?? -1}`;

export function case_fields(): string[] {
  const panel: Panel = { title: "a", handlers: made(2) };
  const before = run(panel, 5);
  panel.apply = (n) => n * n;
  panel.handlers.push(() => 8);
  return [before, run(panel, 5)];
}

export function case_nested(): i32[] {
  const table: Table = [made(1), made(4)];
  table.push([() => 9]);
  table[0]!.push(() => 3);
  return table.map((row) => total(row));
}

export function case_absent(): i32[] {
  const pick = (on: boolean): Handlers | undefined => (on ? made(1) : undefined);
  const one = pick(true);
  const none = pick(false);
  return [one === undefined ? -1 : total(one), none === undefined ? -1 : total(none), pick(true)?.length ?? 0];
}
