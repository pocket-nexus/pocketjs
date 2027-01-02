// Random programs over values that are no bitwise copies: strings, arrays, options and
// sums in locals and in module state, with references into them, loops over them and
// functions that receive them in every way. The programs keep the promise of the alias
// analysis, that nothing writes what a live reference names, at the place or around it.

import { MAIN, OTHER, stateProgram } from "./state.ts";

/** The functions `f0` and `f1` take nothing and return a string. Every cell is exported. */
export function randomOwnershipProgram(seed: number): string {
  return program(seed, 0);
}

/** The same with many locals that get their value on each of several paths: copies of places, and values that are made there. */
export function randomPathsProgram(seed: number): string {
  return program(seed, 30);
}

function program(seed: number, percentChosen: number): string {
  const choices = new Choices(seed);
  const fns = ["f0", "f1"].map((name) => new RandomBody(choices, percentChosen).fn(name));
  return stateProgram(`${LIBRARY}\n${fns.join("\n")}`, ["f0", "f1"]);
}

type Type = "i32" | "str" | "Item" | "[Item]" | "[str]" | "Item?" | "Job";

const CELLS: readonly (readonly [path: string, type: Type])[] = [
  [`${MAIN}.cell(items)`, "[Item]"],
  [`${MAIN}.cell(current)`, "Item"],
  [`${MAIN}.cell(pick)`, "Item?"],
  [`${MAIN}.cell(job)`, "Job"],
  [`${MAIN}.cell(count)`, "i32"],
  [`${OTHER}.cell(label)`, "str"],
  [`${OTHER}.cell(archive)`, "[Item]"],
];

interface Param {
  readonly type: Type;
  readonly mode: "value" | "ref" | "mut";
}

interface LibraryFn {
  readonly name: string;
  readonly params: readonly Param[];
  readonly ret: Type | null;
  /** The storage the function writes: a cell, or a path below a parameter. */
  readonly writes: readonly (string | readonly [param: number, path: string])[];
  readonly body: string;
}

const value = (type: Type): Param => ({ type, mode: "value" });
const mut = (type: Type): Param => ({ type, mode: "mut" });
const ref = (type: Type): Param => ({ type, mode: "ref" });
const COUNT = `${MAIN}.cell(count)`;
const ITEMS = `${MAIN}.cell(items)`;
const CURRENT = `${MAIN}.cell(current)`;

const FUNCTIONS: readonly LibraryFn[] = [
  {
    name: "rename", params: [mut("Item"), value("str")], ret: null, writes: [[0, ".name"], COUNT],
    body: `_0.name = read _1\n${COUNT} = add read ${COUNT}, 1i32`,
  },
  {
    name: "bump", params: [mut("Item")], ret: "i32", writes: [[0, ".n"]],
    body: `_0.n = add read _0.n, read ${COUNT}\nreturn read _0.n`,
  },
  {
    name: "tag", params: [mut("Item"), value("str")], ret: null, writes: [[0, ".tags"]],
    body: `eval rt seq.push(read _0.tags, read _1) : unit\n_0.tags[0i32] = read ${CURRENT}.name`,
  },
  {
    name: "sink", params: [mut("Item"), value("i32")], ret: null, writes: [[0, ".n"], COUNT],
    body: `let _4: i32 = rt num.min(read _1, 3i32) : i32\nlet _2: bool = gt read _4, 0i32\nif read _2 {\neval call @bump(read _0)\n${COUNT} = add read ${COUNT}, 1i32\nlet _3: i32 = sub read _4, 1i32\neval call @sink(read _0, read _3)\n}`,
  },
  {
    name: "describe", params: [value("Item")], ret: "str", writes: [],
    body: `let _1: i32 = rt seq.length(read _0.tags) : i32\nlet _2: str = rt text.format(read _0.name, read _0.n, read _1) : str\nreturn read _2`,
  },
  {
    name: "wrap", params: [value("Item")], ret: "Item?", writes: [],
    body: `let _1: bool = gt read _0.n, 0i32\nlet mut _2: Item? = none: Item?\nif read _1 {\n_2 = make some Item? { read _0 }\n}\nreturn read _2`,
  },
  {
    name: "store", params: [value("Item")], ret: null, writes: [ITEMS],
    body: `eval rt seq.push(read ${ITEMS}, read _0) : unit`,
  },
  {
    name: "setCurrent", params: [value("Item")], ret: "str", writes: [CURRENT],
    body: `${CURRENT} = read _0\nreturn read _0.name`,
  },
  {
    name: "renamed", params: [value("[Item]"), value("str")], ret: "[Item]", writes: [],
    body: `let mut _2: [Item] = array<Item>[]\nfor 'l0 _3: Item in each read _0 {\nlet _4: str = rt text.format(read _1, read _3.n) : str\nlet _5: Item = make struct Item { name = read _4, tags = read _3.tags, n = read _3.n }\neval rt seq.push(read _2, read _5) : unit\n}\nreturn read _2`,
  },
  {
    name: "pickFirst", params: [value("[Item]")], ret: "Item", writes: [],
    body: `return read _0[0i32]`,
  },
  {
    name: "swapNames", params: [mut("Item"), mut("Item")], ret: null, writes: [[0, ".name"], [1, ".name"]],
    body: `let _2: str = read _0.name\n_0.name = read _1.name\n_1.name = read _2`,
  },
  {
    name: "order", params: [ref("Item"), ref("Item")], ret: "i32", writes: [],
    body: `let _2: i32 = mul read ${COUNT}, 0i32\nlet _3: i32 = sub read _0.n, read _1.n\nlet _4: i32 = add read _2, read _3\nreturn read _4`,
  },
  {
    name: "labelOf", params: [value("Item"), value("i32")], ret: "str", writes: [],
    body: `let _2: bool = gt read _0.n, read _1\nif read _2 {\nreturn read _0.name\n}\nreturn read _0.tags[0i32]`,
  },
  {
    name: "currentName", params: [], ret: "str", writes: [],
    body: `return read ${CURRENT}.name`,
  },
];

const LIBRARY = FUNCTIONS.map(({ name, params, ret, body }) => {
  const sigil = { value: "", ref: "&", mut: "&mut " };
  return `fn @${name}(${params.map(({ type, mode }, i) => `_${i}: ${sigil[mode]}${type}`).join(", ")}) -> ${ret ?? "unit"} role=function {\n${body}\n}`;
}).join("\n");

/** A value of its own, for a path that copies nothing. */
const MADE = { Item: 'call @item("made", 3i32)', str: "call @currentName()", "[str]": 'array<str>["made"]', "[Item]": `call @renamed(read ${ITEMS}, "made")` } as const;

class Choices {
  constructor(private state: number) {}

  below(n: number): number {
    // mulberry32
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  }

  chance(percent: number): boolean {
    return this.below(100) < percent;
  }

  pick<T>(items: readonly T[]): T {
    const item = items[this.below(items.length)];
    if (item === undefined) throw new Error("a choice among nothing");
    return item;
  }
}

interface Spot {
  readonly text: string;
  readonly type: Type;
  /** The storage behind the text, with every variable index as `[*]`. */
  readonly storage: string;
  readonly writable: boolean;
}

interface Scope {
  /** Names that can start a place. */
  readonly roots: readonly Spot[];
  /** What the references in scope name: nothing is written there or around it. */
  readonly named: readonly string[];
  /** What a loop runs over: nothing is written in it, other than through its item. */
  readonly iterated: readonly { readonly storage: string; readonly through: string | null }[];
  readonly labels: readonly { readonly name: string; readonly loop: boolean }[];
}

class RandomBody {
  private nextLocal = 0;
  private nextLabel = 0;

  constructor(
    private readonly choices: Choices,
    /** Of the statements, how many choose a value: see `choose`. */
    private readonly percentChosen: number,
  ) {}

  fn(name: string): string {
    const roots = CELLS.map(([path, type]): Spot => ({ text: path, type, storage: path, writable: true }));
    const scope: Scope = { roots, named: [], iterated: [], labels: [] };
    const { lines, scope: end } = this.stmts(scope, 5 + this.choices.below(8), 0);
    return `fn @${name}() -> str role=function {\n${lines.join("\n")}\nreturn ${this.operand("str", end)}\n}`;
  }

  private local(): string {
    return `_${this.nextLocal++}`;
  }

  /** Every place of the type within three steps of a name in scope. */
  private places(type: Type, { roots }: Scope): readonly Spot[] {
    const found: Spot[] = [];
    const visit = (spot: Spot, depth: number) => {
      if (spot.type === type) found.push(spot);
      if (depth === 0) return;
      for (const next of this.parts(spot, selectors)) visit(next, depth - 1);
    };
    const selectors = roots.filter((root) => root.type === "i32" && root.text.startsWith("_") && !root.text.includes(" ")).map((root) => root.text);
    for (const root of roots) visit(root, 3);
    return found;
  }

  private parts({ text, type, storage, writable }: Spot, selectors: readonly string[]): readonly Spot[] {
    const part = (step: string, of: Type, at = step): Spot => ({ text: text + step, type: of, storage: storage + at, writable });
    switch (type) {
      case "Item":
        return [part(".name", "str"), part(".tags", "[str]"), part(".n", "i32")];
      case "[Item]":
      case "[str]": {
        if (selectors.length > 0 && this.choices.chance(10)) return [part(`[read ${this.choices.pick(selectors)}]`, type === "[Item]" ? "Item" : "str", "[*]")];
        const index = this.choices.chance(98) ? this.choices.below(2) : 2;
        return [part(`[${index}i32]`, type === "[Item]" ? "Item" : "str")];
      }
      case "Item?":
        return this.choices.chance(3) ? [part("?", "Item")] : [];
      case "i32":
      case "str":
      case "Job":
        return [];
    }
  }

  private place(type: Type, scope: Scope, fits: (spot: Spot) => boolean = () => true): Spot | null {
    const places = this.places(type, scope).filter(fits);
    return places.length === 0 ? null : this.choices.pick(places);
  }

  /** The write changes what the storage holds as a whole. */
  private canWrite({ named, iterated }: Scope, storage: string, text: string): boolean {
    const around = named.some((other) => isWithin(other, storage) && !isWithin(text, other));
    const inLoop = iterated.some((loop) => meets(loop.storage, storage) && !(loop.through !== null && isWithin(text, loop.through)));
    return !around && !inLoop;
  }

  private target(type: Type, scope: Scope): Spot | null {
    return this.place(type, scope, (spot) => spot.writable && this.canWrite(scope, spot.storage, spot.text));
  }

  private operand(type: Type, scope: Scope): string {
    if (type === "i32" && this.choices.chance(40)) return `${this.choices.below(4)}i32`;
    if (type === "str" && this.choices.chance(25)) return `"${this.choices.pick(["x", "yy", "z"])}"`;
    const place = this.place(type, scope);
    return place === null ? (type === "i32" ? "1i32" : type === "str" ? '"q"' : "none: Item?") : `read ${place.text}`;
  }

  private stmts(scope: Scope, count: number, depth: number): { readonly lines: readonly string[]; readonly scope: Scope; readonly leaves: boolean } {
    const lines: string[] = [];
    let at = scope;
    for (let i = 0; i < count; i++) {
      const made = this.stmt(at, depth);
      lines.push(...made.lines);
      at = made.scope;
      if (made.leaves === true) return { lines, scope: at, leaves: true };
    }
    return { lines, scope: at, leaves: false };
  }

  private block(scope: Scope, depth: number): string {
    return this.stmts(scope, 1 + this.choices.below(4), depth + 1).lines.join("\n");
  }

  private stmt(scope: Scope, depth: number): { readonly lines: readonly string[]; readonly scope: Scope; readonly leaves?: boolean } {
    const { choices } = this;
    // Without such statements the choices of a seed stay as they are.
    if (this.percentChosen > 0 && choices.chance(this.percentChosen)) return this.choose(scope, depth);
    const simple = ["let", "let", "let", "ref", "ref", "mut", "assign", "assign", "assign", "push", "push", "pop", "call", "call", "call", "call", "append", "update", "struct", "log", "job"] as const;
    const nested = ["if", "each", "each", "range", "match", "match", "sort", "block"] as const;
    const kind = depth < 3 && choices.chance(35) ? choices.pick(nested) : scope.labels.length > 0 && choices.chance(6) ? "jump" : choices.pick(simple);
    const only = (...lines: string[]) => ({ lines, scope });
    const withRoot = (spot: Spot, ...lines: string[]) => ({ lines, scope: { ...scope, roots: [...scope.roots, spot] } });
    const anyType = () => choices.pick(["i32", "str", "Item", "Item", "[Item]", "[str]", "Item?"] as const);
    switch (kind) {
      case "let": {
        const type = anyType();
        const from = this.operand(type, scope);
        if (type !== "Item?" && from.startsWith("none")) return only();
        const local = this.local();
        const writable = choices.chance(50);
        return withRoot({ text: local, type, storage: local, writable }, `let ${writable ? "mut " : ""}${local}: ${type} = ${from}`);
      }
      case "ref":
      case "mut": {
        const type = choices.pick(["Item", "Item", "str", "[str]", "[Item]", "i32"] as const);
        const from = this.place(type, scope, (spot) => kind === "ref" || (spot.writable && !scope.iterated.some((loop) => meets(loop.storage, spot.storage) && !(loop.through !== null && isWithin(spot.text, loop.through)))));
        if (from === null) return only();
        const local = this.local();
        const made = withRoot({ text: local, type, storage: from.storage, writable: kind === "mut" }, `let ${local}: ${kind === "mut" ? "&mut " : "&"}${type} = ref ${kind === "mut" ? "mut " : ""}${from.text}`);
        return { ...made, scope: { ...made.scope, named: [...scope.named, from.storage] } };
      }
      case "assign": {
        const type = anyType();
        const to = this.target(type, scope);
        return to === null ? only() : only(`${to.text} = ${this.operand(type, scope)}`);
      }
      case "push": {
        const type = choices.pick(["Item", "str"] as const);
        const to = this.target(`[${type}]`, scope);
        return to === null ? only() : only(`eval rt seq.push(read ${to.text}, ${this.operand(type, scope)}) : unit`);
      }
      case "pop": {
        const from = this.target("[Item]", scope);
        if (from === null) return only();
        const local = this.local();
        return withRoot({ text: local, type: "Item?", storage: local, writable: false }, `let ${local}: Item? = rt seq.pop(read ${from.text}) : Item?`);
      }
      case "call":
        return this.call(scope);
      case "append": {
        const to = this.target("str", scope);
        return to === null ? only() : only(`eval rt text.append(read ${to.text}, ${this.operand("str", scope)}) : unit`);
      }
      case "update": {
        const array = this.target("[Item]", scope);
        return array === null ? only() : only(`${array.text} = call @renamed(read ${array.text}, ${this.operand("str", scope)})`);
      }
      case "struct": {
        const to = this.target("Item", scope);
        if (to === null) return only();
        const from = choices.chance(60) ? to : (this.place("Item", scope) ?? to);
        return only(`${to.text} = make struct Item { name = read ${from.text}.name, tags = read ${from.text}.tags, n = ${this.operand("i32", scope)} }`);
      }
      case "log":
        return only(`eval rt host.log(${this.operand("str", scope)}, ${this.operand("i32", scope)}) : unit`);
      case "job": {
        const to = this.target("Job", scope);
        const item = this.place("Item", scope);
        if (to === null || item === null) return only();
        const next = `${to.text} = ${choices.chance(50) ? `make sum Job::Run { item = read ${item.text}, left = ${this.operand("i32", scope)} }` : `make sum Job::Done { text = ${this.operand("str", scope)} }`}`;
        if (choices.chance(50)) return only(next);
        const held = this.local();
        return withRoot({ text: held, type: "Job", storage: held, writable: false }, `let ${held}: Job = read ${to.text}`, next);
      }
      case "jump": {
        const label = choices.pick(scope.labels);
        return { lines: [`${label.loop && choices.chance(50) ? "continue" : "break"} ${label.name}`], scope, leaves: true };
      }
      case "if": {
        const cond = this.local();
        const lines = [`let ${cond}: bool = ${choices.pick(["lt", "gt", "eq"])} ${this.operand("i32", scope)}, ${this.operand("i32", scope)}`, `if read ${cond} {`, this.block(scope, depth)];
        if (choices.chance(50)) lines.push("} else {", this.block(scope, depth));
        return only(...lines, "}");
      }
      case "block": {
        const name = `'l${this.nextLabel++}`;
        return only(`block ${name} {`, this.block({ ...scope, labels: [...scope.labels, { name, loop: false }] }, depth), "}");
      }
      case "range": {
        const name = `'l${this.nextLabel++}`;
        const local = this.local();
        const inner: Scope = { ...scope, roots: [...scope.roots, { text: local, type: "i32", storage: local, writable: false }], labels: [...scope.labels, { name, loop: true }] };
        return only(`for ${name} ${local}: i32 in range(0i32, ${choices.below(4)}i32) {`, this.block(inner, depth), "}");
      }
      case "each":
        return only(...this.each(scope, depth));
      case "match":
        return only(...this.match(scope, depth));
      case "sort":
        return only(...this.sort(scope));
    }
  }

  /**
   * A local without a value at its declaration, a value for it on each of two paths, and a
   * use that only reads it, possibly after other statements. They know nothing of what it was
   * copied from, and a path copies from its own locals too.
   */
  private choose(scope: Scope, depth: number): { readonly lines: readonly string[]; readonly scope: Scope } {
    const { choices } = this;
    const type = choices.pick(["Item", "Item", "str", "str", "[str]", "[Item]"] as const);
    const local = this.local();
    const path = (): readonly string[] => {
      const { lines, scope: end, leaves } = this.stmts(scope, depth < 3 && choices.chance(40) ? 1 + choices.below(2) : 0, depth + 1);
      if (leaves) return lines;
      const place = choices.chance(70) ? this.place(type, end) : null;
      return [...lines, `${local} = ${place === null ? MADE[type] : `read ${place.text}`}`];
    };
    const cond = this.local();
    const lines = [
      `let ${local}: ${type}`,
      `let ${cond}: bool = ${choices.pick(["lt", "gt", "eq"])} ${this.operand("i32", scope)}, ${this.operand("i32", scope)}`,
      `if read ${cond} {`, ...path(), "} else {", ...path(), "}",
      // The names of these statements end with the block, and a jump leaves it alone.
      "block {", ...this.stmts({ ...scope, labels: [] }, depth < 3 ? choices.below(3) : 0, depth + 1).lines, "}",
    ];
    const size = this.local();
    if (type === "Item" || type === "str") {
      const text = `read ${local}${type === "Item" ? ".name" : ""}`;
      lines.push(`eval rt host.log(${text}) : unit`, `let ${size}: i32 = rt text.length(${text}) : i32`);
    } else lines.push(`let ${size}: i32 = rt seq.length(read ${local}) : i32`, `eval rt host.log(read ${size}) : unit`);
    const roots: readonly Spot[] = choices.chance(35) ? [{ text: local, type, storage: local, writable: false }] : [];
    return { lines, scope: { ...scope, roots: [...scope.roots, ...roots] } };
  }

  private each(scope: Scope, depth: number): readonly string[] {
    const { choices } = this;
    const binding = choices.pick(["value", "value", "ref", "mut"] as const);
    const from = this.place("[Item]", scope, (spot) => binding !== "mut" || (spot.writable && this.canWrite(scope, spot.storage, spot.text)));
    if (from === null) return [];
    const name = `'l${this.nextLabel++}`;
    const item = this.local();
    const index = choices.chance(30) ? this.local() : null;
    const sigil = { value: choices.chance(40) ? "mut " : "", ref: "", mut: "" }[binding];
    const type = { value: "Item", ref: "&Item", mut: "&mut Item" }[binding];
    const spot: Spot = { text: item, type: "Item", storage: binding === "value" ? item : `${from.storage}[*]`, writable: binding === "mut" || sigil !== "" };
    const roots = [...scope.roots, spot, ...(index === null ? [] : [{ text: index, type: "i32", storage: index, writable: false } as const])];
    const inner: Scope = {
      roots,
      named: binding === "value" ? scope.named : [...scope.named, spot.storage],
      iterated: [...scope.iterated, { storage: from.storage, through: binding === "mut" ? item : null }],
      labels: [...scope.labels, { name, loop: true }],
    };
    return [`for ${name} ${sigil}${item}: ${type}${index === null ? "" : `, ${index}: i32`} in each read ${from.text} {`, this.block(inner, depth), "}"];
  }

  private match(scope: Scope, depth: number): readonly string[] {
    const type = this.choices.pick(["Item?", "Job"] as const);
    const on = this.place(type, scope);
    if (on === null) return [];
    const within = (...parts: readonly (readonly [step: string, type: Type])[]): Scope => ({
      ...scope,
      roots: [...scope.roots, ...parts.map(([step, of]): Spot => ({ text: on.text + step, type: of, storage: on.storage + step, writable: on.writable }))],
    });
    // The arm may replace what it was chosen for; a later use of the payload is a trap then.
    if (type === "Item?") return [`match ${on.text} exhaustive {`, "some => {", this.block(within(["?", "Item"]), depth), "}", "none => {", this.block(scope, depth), "}", "}"];
    const run = within([" as Run::item", "Item"], [" as Run::left", "i32"]);
    const done = within([" as Done::text", "str"]);
    return [`match ${on.text} {`, "variant Run => {", this.block(run, depth), "}", "variant Done => {", this.block(done, depth), "}", "}"];
  }

  private sort(scope: Scope): readonly string[] {
    const target = this.target("[Item]", scope);
    if (target === null) return [];
    const [a, b, result] = [this.local(), this.local(), this.local()];
    const compare = this.choices.chance(50) ? `${result} = sub read ${a}.n, read ${b}.n` : `${result} = call @order(read ${a}, read ${b})`;
    return [`sortBy ${target.text} (${a}: &Item, ${b}: &Item) -> ${result}: i32 {`, compare, "}"];
  }

  private call(scope: Scope): { readonly lines: readonly string[]; readonly scope: Scope } {
    const { choices } = this;
    const nothing = { lines: [], scope };
    const callee = choices.pick(FUNCTIONS);
    const args: { readonly text: string; readonly storage: string | null }[] = [];
    for (const [i, { type, mode }] of callee.params.entries()) {
      if (mode === "value") {
        const text = this.operand(type, scope);
        if (text.startsWith("none")) return nothing;
        args.push({ text, storage: null });
        continue;
      }
      const below = callee.writes.flatMap((write) => (typeof write !== "string" && write[0] === i ? [write[1]] : []));
      const place = this.place(type, scope, (spot) => mode === "ref" || (spot.writable && below.every((path) => this.canWrite(scope, spot.storage + path, spot.text))));
      if (place === null) return nothing;
      args.push({ text: `read ${place.text}`, storage: place.storage });
    }
    const state = callee.writes.filter((write) => typeof write === "string");
    if (state.some((cell) => !this.canWrite(scope, cell, cell))) return nothing;
    // A reference parameter names its argument while the callee runs.
    if (args.some(({ storage }) => storage !== null && state.some((cell) => isWithin(storage, cell)))) return nothing;
    const lent = args.flatMap(({ storage }, i) => (storage === null ? [] : [{ storage, mode: callee.params[i]?.mode }]));
    if (lent.some((one, i) => lent.some((other, j) => i < j && (one.mode === "mut" || other.mode === "mut") && meets(one.storage, other.storage)))) return nothing;

    const call = `call @${callee.name}(${args.map(({ text }) => text).join(", ")})`;
    if (callee.ret === null || choices.chance(15)) return { lines: [`eval ${call}`], scope };
    const to = choices.chance(40) ? this.target(callee.ret, scope) : null;
    if (to !== null) return { lines: [`${to.text} = ${call}`], scope };
    const local = this.local();
    return { lines: [`let ${local}: ${callee.ret} = ${call}`], scope: { ...scope, roots: [...scope.roots, { text: local, type: callee.ret, storage: local, writable: false }] } };
  }
}

/** The steps of a storage text. The start, a cell or a local, is one step. */
function stepsOf(storage: string): readonly string[] {
  return storage.replace(/\.unit\(.*?\)\.cell/, "-").split(/(?=\.)|(?=\[)|(?=\?)|(?= as )/);
}

/** `inner` is the storage `outer` or a part of it. */
function isWithin(inner: string, outer: string): boolean {
  const [within, around] = [stepsOf(inner), stepsOf(outer)];
  return around.length <= within.length && around.every((step, i) => sameStep(step, within[i]));
}

function meets(a: string, b: string): boolean {
  return isWithin(a, b) || isWithin(b, a);
}

function sameStep(a: string, b: string | undefined): boolean {
  return a === b || (b !== undefined && a.startsWith("[") && b.startsWith("[") && (a === "[*]" || b === "[*]")) || (b !== undefined && a.startsWith(" as ") && b.startsWith(" as ") && a.split("::")[0] !== b.split("::")[0]);
}
