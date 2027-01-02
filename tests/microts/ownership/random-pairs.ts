// Random programs whose calls get two places: one object twice, an object and a part of it, or
// elements at positions the program computes, which are one element or two. The functions write
// and read both and call each other with the two exchanged, so what a call does shows whether the
// places are one.
//
// Where a function can store a string or an array it uses under the other name, computed
// positions always differ: the alias analysis rejects the other programs.

import { WORLD } from "./cases-parts.ts";

const FUNCTIONS = 3;

/** Statements over `_0: &mut Node` and `_1: &mut Node`; `#` is a fresh local. */
const OVER_NODES: readonly string[] = [
  "_0.n = add read _0.n, read _1.n",
  "_1.n = sub read _1.n, 1i32",
  "let _#: i32 = read _0.n\n  _0.n = read _1.n\n  _1.n = read _#",
  'eval rt seq.push(read _0.tags, "p") : unit',
  "let _#: str = rt text.format(read _1.n) : str\n  eval rt seq.push(read _1.tags, read _#) : unit",
  "let _#: &mut [str] = ref mut _1.tags\n  eval rt seq.push(read _#, \"r\") : unit",
  "let _#: i32 = rt seq.length(read _1.tags) : i32\n  eval rt host.log(read _0.n, read _#) : unit",
];
const STORES_OVER_NODES: readonly string[] = ["let _#: [str] = read _0.tags\n  _0.tags = read _1.tags\n  _1.tags = read _#", "_0 = read _1", "_1.tags = read _0.tags"];
/** The same over `_0: &mut Node` and `_1: &mut [str]`. */
const OVER_PART: readonly string[] = [
  "_0.n = add read _0.n, 1i32",
  "let _#: str = rt text.format(read _0.n) : str\n  eval rt seq.push(read _1, read _#) : unit",
  'eval rt seq.push(read _0.tags, "q") : unit',
  "let _#: i32 = rt seq.length(read _1) : i32\n  _0.n = read _#",
];
const STORES_OVER_PART: readonly string[] = ["let _#: [str] = read _1\n  _0.tags = read _#", "_1 = read _0.tags"];

export function randomPairsProgram(seed: number): string {
  const random = generator(seed);
  const below = (count: number) => Math.floor(random() * count);
  const pick = (from: readonly string[]) => from[below(from.length)] ?? "";
  const stores = seed % 2 === 0;
  const fns = (name: string, second: string, statements: readonly string[], calls: readonly string[]) =>
    Array.from({ length: FUNCTIONS }, (_, i) => {
      let next = 3;
      const lines: string[] = [];
      for (let count = 1 + below(4); count > 0; count--) {
        if (below(4) > 0) {
          const line = pick(statements);
          lines.push(line.replaceAll("#", String(next)));
          if (line.includes("#")) next++;
          continue;
        }
        lines.push(`let _${next}: bool = gt read _2, 0i32`, `if read _${next} {`, `let _${next + 1}: i32 = sub read _2, 1i32`, `eval call ${pick(calls)}, read _${next + 1})`, "}");
        next += 2;
      }
      return `fn @${name}${i}(_0:a: &mut Node, _1:b: ${second}, _2:left: i32) -> i32 role=function {\n  ${lines.join("\n  ")}\n  return read _0.n\n}`;
    }).join("\n");
  const some = (name: string, args: string) => Array.from({ length: FUNCTIONS }, (_, i) => `@${name}${i}(${args}`);
  const nodes = fns("n", "&mut Node", stores ? [...OVER_NODES, ...STORES_OVER_NODES] : OVER_NODES, [...some("n", "read _0, read _1"), ...some("n", "read _1, read _0"), ...some("p", "read _0, read _1.tags"), ...some("p", "read _1, read _1.tags")]);
  const parts = fns("p", "&mut [str]", stores ? [...OVER_PART, ...STORES_OVER_PART] : OVER_PART, [...some("p", "read _0, read _1"), ...some("p", "read _0, read _0.tags")]);

  const element = () => pick(["read _0.items[read _2]", "read _0.items[read _3]", "read _1", ...(stores ? [] : ["read _0.items[1i32]", "read _0.items[0i32]"])]);
  let next = 4;
  const lines = Array.from({ length: 1 + below(4) }, () => {
    const call = below(2) === 0 ? `@n${below(FUNCTIONS)}(${element()}, ${element()}, 2i32)` : `@p${below(FUNCTIONS)}(${element()}, ${element()}.tags, 2i32)`;
    if (below(2) === 0) return pick([`eval call ${call}`, `_0.w = call ${call}`, `_0.items[read _2].n = call ${call}`]);
    const result = `_${next++}`;
    return `let ${result}: i32 = call ${call}\n  _0.total = add read _0.total, read ${result}`;
  });
  return `${WORLD.replace("export fn", "cap %host host\nexport fn")}
${nodes}
${parts}
fn @all(_0:this: &mut World, _1:own: &mut Node, _2:i: i32, _3:j: i32) -> unit role=function {
  ${lines.join("\n  ")}
}
fn @f() -> World role=function labels=2 {
  let mut _0: World = call @world()
  let mut _1: Node = make struct Node { n = 7i32, tags = read _0.items[1i32].tags }
  for 'l0 _2: i32 in range(0i32, 2i32) {
    for 'l1 _3: i32 in range(0i32, 2i32) {
      ${stores ? "let _4: bool = ne read _2, read _3\n      if read _4 {\n        eval call @all(read _0, read _1, read _2, read _3)\n      }" : "eval call @all(read _0, read _1, read _2, read _3)"}
    }
  }
  eval rt host.log(read _1.n) : unit
  return read _0
}`;
}

/** mulberry32 */
function generator(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
