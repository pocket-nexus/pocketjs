// A call gets two elements of one array at positions that the program computes.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Body { x: i32; hits: i32[]; home: { n: i32 } }

const body = (x: i32): Body => ({ x, hits: [], home: { n: x } });
const bodies = (): Body[] => [body(1), body(2), body(3)];
const collide = (a: Body, b: Body): void => { a.x += b.x; b.hits.push(a.x); };
const take = (to: i32[], from: readonly i32[]): void => { to.push(from.length); };

const swapHome = (a: Body, b: Body): void => {
  const n = a.home.n;
  a.home.n = b.home.n;
  b.home.n = n;
};

const text = (bs: readonly Body[]): string => bs.map((b) => `${b.x}[${b.hits.join()}]${b.home.n}`).join(" ");

export function case_constant_positions(): string {
  const bs = bodies();
  collide(bs[0]!, bs[1]!);
  collide(bs[2]!, bs[0]!);
  return text(bs);
}

export function case_all_pairs(): string {
  const bs = bodies();
  for (let i: i32 = 0; i < bs.length; i++) for (let j: i32 = i + 1; j < bs.length; j++) collide(bs[i]!, bs[j]!);
  return text(bs);
}

export function case_neighbours(): string {
  const bs = bodies();
  for (let i: i32 = 1; i < bs.length; i++) collide(bs[i]!, bs[i - 1]!);
  return text(bs);
}

export function case_parts_of_two(): string {
  const bs = bodies();
  bs[1]!.hits.push(9);
  take(bs[0]!.hits, bs[1]!.hits);
  return text(bs);
}

export function case_exchanged(): string {
  const bs = bodies();
  for (let i: i32 = 0; i + 1 < bs.length; i++) swapHome(bs[i]!, bs[i + 1]!);
  return text(bs);
}

export function case_in_state(): string {
  const own = { bs: bodies(), at: 0 as i32 };
  collide(own.bs[own.at]!, own.bs[own.at + 1]!);
  own.at++;
  collide(own.bs[own.at]!, own.bs[own.at + 1]!);
  return text(own.bs);
}
