// Random programs whose calls get an object and a reference into one of its fields. The
// functions use the other fields through the object and the element through the reference, and
// call each other in any order, so the parts a function needs are those of a whole cycle of
// calls.

import { WORLD } from "./cases-parts.ts";

const FUNCTIONS = 4;

/** Statements over `_0: &mut World` and `_1: &mut Node`. None reaches `_0.items`; `#` is a fresh local. */
const STATEMENTS: readonly string[] = [
  "_1.n = add read _1.n, read _0.w",
  "_0.total = add read _0.total, read _1.n",
  "_0.w = add read _0.w, 1i32",
  "eval rt seq.push(read _1.tags, read _0.label) : unit",
  '_0.label = "new"',
  "_0.label = rt text.format(read _0.label, read _1.n) : str",
  "let _#: str = read _0.label\n  eval rt seq.push(read _1.tags, read _#) : unit",
  "eval rt host.log(read _0.label, read _1.n) : unit",
  "let _#: & str = ref _0.label\n  eval rt host.log(read _#) : unit",
  "let _#: &mut i32 = ref mut _0.total\n  _# = add read _#, 2i32",
];

export function randomPartsProgram(seed: number): string {
  const random = generator(seed);
  const below = (count: number) => Math.floor(random() * count);
  const functions = Array.from({ length: FUNCTIONS }, (_, i) => {
    let next = 3;
    const lines: string[] = [];
    for (let count = 1 + below(4); count > 0; count--) {
      if (below(3) > 0) {
        const line = STATEMENTS[below(STATEMENTS.length)] ?? "";
        lines.push(line.replaceAll("#", String(next)));
        if (line.includes("#")) next++;
        continue;
      }
      lines.push(`let _${next}: bool = gt read _2, 0i32`, `if read _${next} {`, `let _${next + 1}: i32 = sub read _2, 1i32`, `eval call @m${below(FUNCTIONS)}(read _0, read _1, read _${next + 1})`, "}");
      next += 2;
    }
    return `fn @m${i}(_0:this: &mut World, _1:x: &mut Node, _2:left: i32) -> unit role=function {\n  ${lines.join("\n  ")}\n}`;
  });
  return `${WORLD.replace("export fn", "cap %host host\nexport fn")}
${functions.join("\n")}
fn @all(_0:this: &mut World) -> unit role=function labels=1 {
  for 'l0 _1:x: &mut Node in each read _0.items {
    eval call @m${below(FUNCTIONS)}(read _0, read _1, 3i32)
  }
  eval call @m${below(FUNCTIONS)}(read _0, read _0.items[${below(2)}i32], 2i32)
}
fn @f() -> World role=function {
  let mut _0: World = call @world()
  eval call @all(read _0)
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
