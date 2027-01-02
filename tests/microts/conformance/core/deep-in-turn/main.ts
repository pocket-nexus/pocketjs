// Types whose values hold values of each other in turn, so that none has a place of its own
// type. The values are dropped, replaced and taken apart.
import type { i32 } from "@pocketjs/framework/solid/std";

const MANY: i32 = 20000;
const FEW: i32 = 40;

type Ask = { kind: "ask"; id: i32; answer: Answer | null } | { kind: "quiet" };
type Answer = { kind: "answer"; text: string; ask: Ask | null } | { kind: "none" };

function talk(turns: i32): Ask {
  let ask: Ask = { kind: "quiet" };
  for (let i: i32 = 0; i < turns; i++) {
    const answer: Answer = { kind: "answer", text: `t${i}`, ask };
    ask = { kind: "ask", id: i, answer };
  }
  return ask;
}

export function case_unions_dropped(): i32 {
  const ask = talk(MANY);
  return ask.kind === "ask" ? ask.id : -1;
}

export function case_unions_taken_apart(): string {
  let at: Ask = talk(FEW);
  const seen: string[] = [];
  while (at.kind === "ask") {
    const answer: Answer | null = at.answer;
    if (answer === null || answer.kind === "none") break;
    seen.push(answer.text);
    if (answer.ask === null) break;
    at = answer.ask;
  }
  return seen.join("");
}

interface Folder {
  name: string;
  shelves: Shelf[];
}
interface Shelf {
  at: i32;
  folders: Folder[];
}

function folders(depth: i32): Folder {
  let folder: Folder = { name: "last", shelves: [] };
  for (let i: i32 = 0; i < depth; i++) {
    folder = { name: `f${i}`, shelves: [{ at: -i, folders: [] }, { at: i, folders: [folder, { name: "side", shelves: [{ at: 0, folders: [] }] }] }, { at: 0, folders: [] }] };
  }
  return folder;
}

export function case_arrays_dropped(): string {
  const folder = folders(MANY);
  return `${folder.name} ${folder.shelves.length} ${folder.shelves[1]!.folders.length}`;
}

export function case_arrays_replaced(): string {
  const folder = folders(MANY);
  folder.shelves[1]!.folders[0] = { name: "new", shelves: [] };
  return folder.shelves[1]!.folders.map(({ name }) => name).join(" ");
}

type Left = { kind: "same"; left: Left } | { kind: "turn"; right: Right } | { kind: "end" };
type Right = { kind: "same"; right: Right } | { kind: "turn"; left: Left } | { kind: "end" };

/** Runs of each type, of the length `run`. */
function path(steps: i32, run: i32): Left {
  let left: Left = { kind: "end" };
  for (let i: i32 = 0; i < steps; i++) {
    let right: Right = { kind: "turn", left };
    for (let k: i32 = 0; k < run; k++) right = { kind: "same", right };
    left = { kind: "turn", right };
    for (let k: i32 = 0; k < run; k++) left = { kind: "same", left };
  }
  return left;
}

export function case_runs_of_each_type(): string[] {
  return [path(MANY, 0).kind, path(2, MANY).kind, path(200, 100).kind];
}

interface Red {
  n: i32;
  green: Green | null;
}
interface Green {
  n: i32;
  blue: Blue | null;
}
interface Blue {
  n: i32;
  red: Red | null;
}

export function case_ring_of_three(): i32 {
  let red: Red = { n: 0, green: null };
  for (let i: i32 = 1; i < MANY; i++) red = { n: i, green: { n: i, blue: { n: i, red } } };
  return red.n + (red.green?.blue?.red?.n ?? 0);
}

interface Top {
  n: i32;
  mid: Mid | null;
  low: Low | null;
}
interface Mid {
  n: i32;
  top: Top | null;
  low: Low | null;
}
interface Low {
  n: i32;
  top: Top | null;
  mid: Mid | null;
}

export function case_three_that_hold_each_other(): i32 {
  let top: Top = { n: 0, mid: null, low: null };
  for (let i: i32 = 1; i <= FEW; i++) {
    const low: Low = { n: i, top: i % 3 === 0 ? null : top, mid: { n: -i, top: null, low: null } };
    top = { n: i, mid: { n: i, top: i % 3 === 0 ? top : null, low: i % 2 === 0 ? low : null }, low: i % 2 === 0 ? null : low };
  }
  return top.n;
}

// Each of the three has a shorter way back to itself than the one that the values take.
type Sky = { kind: "sun"; suns: Sun[] } | { kind: "moon"; moons: Moon[] };
type Sun = { kind: "sky"; skies: Sky[] } | { kind: "out" };
type Moon = { kind: "sky"; skies: Sky[] } | { kind: "sun"; suns: Sun[] };

export function case_the_longer_way_round(): i32 {
  let sky: Sky = { kind: "sun", suns: [{ kind: "out" }] };
  for (let i: i32 = 0; i < FEW; i++) {
    sky = { kind: "moon", moons: [{ kind: "sky", skies: [] }, { kind: "sun", suns: [{ kind: "out" }, { kind: "sky", skies: [sky] }] }] };
  }
  return sky.kind === "moon" ? sky.moons.length : 0;
}
