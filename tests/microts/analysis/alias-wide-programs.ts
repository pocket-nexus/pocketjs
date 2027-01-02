// Random programs in which the objects of many arrays have more pairs of names than the
// analysis keeps apart. The arrays form groups, and each one gets objects of others of its
// group: in one loop, in functions that one call runs in a row, or in functions that call each
// other. At the end some arrays are emptied, one object is written, and all arrays are read.

import { random, type RandomModule } from "./alias-programs.ts";

export function randomWideModule(seed: number, count: number): RandomModule {
  const lines = ["interface P { n: i32 }", "function move(to: P[], from: P[]): void { if (to.length < 6) to.push(from[0]!); }"];
  const cases: { name: string; from: number; to: number }[] = [];
  for (let i = 0; i < count; i++) {
    const text = program(random(seed * 1000 + i), String(i));
    cases.push({ name: `case${i}`, from: lines.length + 1, to: lines.length + text.length });
    lines.push(...text);
  }
  return { source: `${lines.join("\n")}\n`, cases };
}

function program(next: () => number, id: string): readonly string[] {
  const int = (below: number): number => Math.floor(next() * below);
  const size = 18 + int(8);
  const count = size * (2 + int(2));
  const form = (["loop", "functions", "recursion"] as const)[int(3)] ?? "loop";
  const inFields = form !== "loop" && int(3) === 0;
  const all = Array.from({ length: count }, (_, i) => i);
  const name = (i: number): string => (inFields ? `s${id}.g${i}` : `g${id}x${i}`);
  const fresh = (i: number): string => `[{ n: ${i} }, { n: ${i + 1000} }]`;
  const arrays = inFields
    ? [`const s${id}: { ${all.map((i) => `g${i}: P[]`).join("; ")} } = { ${all.map((i) => `g${i}: ${fresh(i)}`).join(", ")} };`]
    : all.map((i) => `let ${name(i)}: P[] = ${fresh(i)};`);

  // Where the objects of an array come from: the next one, one of a few that all others know, or any.
  const shape = int(3);
  const source = (group: number, i: number): number => group * size + (shape === 0 ? (i + 1) % size : int(shape === 1 ? 3 : size));
  const exchange = (to: string, from: string): string => {
    const kind = int(10);
    if (kind < 5) return `if (${to}.length < 6) ${to}.push(${from}[${int(2)}]!);`;
    if (kind < 7) return `${to}[${int(2)}] = ${from}[${int(2)}]!;`;
    if (kind < 8) return `if (${to}.length > 3) ${to}.pop();`;
    return kind < 9 ? `{ const held = ${to}[0]!; ${to}[0] = ${from}[1]!; ${from}[1] = held; }` : `move(${to}, ${from});`;
  };
  const exchanges = all.flatMap((to) => {
    const from = source(Math.floor(to / size), to % size);
    return from === to ? [] : [exchange(name(to), name(from))];
  });
  // A swap with a random one moves an exchange: the order decides how many rounds an object takes to get somewhere.
  for (const [i, own] of exchanges.entries()) {
    const other = int(exchanges.length);
    if (int(2) === 0) [exchanges[i], exchanges[other]] = [exchanges[other] ?? own, own];
  }

  const written = int(count);
  const isNear = (i: number): boolean => Math.floor(i / size) === Math.floor(written / size);
  const emptied = all.filter((i) => i !== written && (isNear(i) ? int(60) > 0 : int(3) === 0));
  const end = [
    ...emptied.map((i) => `${name(i)} = [];`),
    `${name(written)}[${int(2)}]!.n += 5000;`,
    "const log: i32[] = [];",
    ...all.map((i) => `for (const p of ${name(i)}) log.push(p.n); log.push(-1);`),
    "return log;",
    "}",
  ];
  const rounds = 1 + int(4);
  const loop = `for (let r: i32 = 0; r < ${rounds}; r++) {`;
  const start = `export function case${id}(): i32[] {`;
  if (form === "loop") return [start, ...arrays, loop, ...exchanges, "}", ...end];
  const functions = exchanges.map((code, i) => {
    const again = form === "recursion" && i % 5 === 0 ? ` if (d > 0) f${id}x${(i + 1 + int(3)) % exchanges.length}(d - 1);` : "";
    return `function f${id}x${i}(d: i32): void { ${code}${again} }`;
  });
  return [...arrays, ...functions, start, loop, ...exchanges.map((_, i) => `f${id}x${i}(1);`), "}", ...end];
}
