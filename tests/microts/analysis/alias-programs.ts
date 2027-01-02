// Random programs over records in arrays, fields, locals, parameters and module-level
// bindings. Each one reads everything it can still reach at the end, so a write that got
// lost, or reached one name too many, changes the result.

const TYPES = `interface P { x: i32; y: i32; }
interface U { n: i32; at: P; tags: P[]; alt?: P; ns: i32[]; }
interface X { x: i32; }
const altOf = (u: U): i32 => u.alt?.x ?? -2;
const pick = (list: P[], at: i32, _later: i32): P => list[at]!;
const through = (get: (u: U) => P, u: U): P => get(u);
const sumOf = (u: U): i32 => { let sum: i32 = 0; for (const n of u.ns) sum += n; return sum; };
const countOf = (u: U): i32 => u.ns.length;
const write = (ns: i32[], at: i32, n: i32): void => { ns[at] = n; };
const getters: ((u: U) => P)[] = [(u) => u.at, (u) => u.tags[0]!, (u) => ({ ...u.at })];
`;

type Type = "P" | "U" | "P[]" | "U[]" | "i32[]";

interface Variable {
  readonly name: string;
  readonly type: Type;
  readonly mutable: boolean;
}

interface Helper {
  readonly name: string;
  readonly params: readonly Type[];
  readonly result: Type | null;
}

export interface RandomModule {
  readonly source: string;
  /** The names of the exported functions, and the lines each one's program takes. */
  readonly cases: readonly { readonly name: string; readonly from: number; readonly to: number }[];
}

export function randomModule(seed: number, count: number): RandomModule {
  const lines = TYPES.trimEnd().split("\n");
  const cases: { name: string; from: number; to: number }[] = [];
  for (let i = 0; i < count; i++) {
    const text = new Generator(random(seed * 1000 + i), String(i)).program().trimEnd().split("\n");
    cases.push({ name: `case${i}`, from: lines.length + 1, to: lines.length + text.length });
    lines.push(...text);
  }
  return { source: `${lines.join("\n")}\n`, cases };
}

/** A generator of numbers from 0 to below 1 (mulberry32). */
export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Generator {
  private counter = 0;
  private variables: Variable[] = [];
  private indices: string[] = [];
  /** The integer variables that are assigned: a position relative to one changes with it. */
  private numbers: string[] = [];
  private helpers: Helper[] = [];
  /** The arrays a surrounding loop runs over do not grow, so that it ends. */
  private loops = 0;
  /** The arguments of a call contain no call. */
  private nesting = 0;

  constructor(
    private readonly next: () => number,
    private readonly id: string,
  ) {}

  program(): string {
    const globals: Variable[] = [{ name: `gs${this.id}`, type: "U[]", mutable: true }, { name: `gp${this.id}`, type: "P", mutable: true }];
    const out = [`let gs${this.id}: U[] = ${this.fresh("U[]")};`, `let gp${this.id}: P = ${this.fresh("P")};`];
    for (let i = this.int(3); i > 0; i--) out.push(this.helper(globals));
    // Each function these give has an index of its own.
    out.push(`const put${this.id} = (at: i32): ((p: P) => void) => (p) => { gs${this.id}[0]!.tags[at] = p; };`);
    out.push(`const take${this.id} = (at: i32): (() => P) => () => gs${this.id}[1]!.tags[at]!;`);
    this.variables = globals;
    const body = ["const log: i32[] = [];"];
    for (const [name, type] of [["us", "U[]"], ["ps", "P[]"], ["p", "P"], ["ns", "i32[]"]] as const) {
      body.push(`let ${name}: ${type} = ${this.fresh(type)};`);
      this.variables = [...this.variables, { name, type, mutable: true }];
    }
    body.push(...this.statements(3 + this.int(7), 0));
    for (const { name, type } of this.variables) body.push(...dump(name, type));
    out.push(`export function case${this.id}(): i32[] {`, ...body, "return log;", "}");
    return out.join("\n");
  }

  private helper(globals: readonly Variable[]): string {
    const params = Array.from({ length: 1 + this.int(2) }, (): Variable => ({ name: this.name("a"), type: this.pick<Type>(["P", "U", "P[]", "U[]", "i32[]"]), mutable: this.chance(0.1) }));
    const result = this.chance(0.5) ? this.pick<Type>(["P", "U", "P[]"]) : null;
    this.variables = [...globals, ...params];
    const body = this.statements(1 + this.int(3), 1, false);
    if (result !== null) body.push(`return ${this.value(result)};`);
    const name = `h${this.id}_${this.helpers.length}`;
    this.helpers.push({ name, params: params.map(({ type }) => type), result });
    return [`function ${name}(${params.map((param) => `${param.name}: ${param.type}`).join(", ")}): ${result ?? "void"} {`, ...body, "}"].join("\n");
  }

  // Choices

  private int(below: number): number {
    return Math.floor(this.next() * below);
  }

  private chance(part: number): boolean {
    return this.next() < part;
  }

  private pick<T>(from: readonly T[]): T {
    const item = from[this.int(from.length)];
    if (item === undefined) throw new Error("nothing to choose from");
    return item;
  }

  private name(prefix: string): string {
    return `${prefix}${this.counter++}`;
  }

  // Statements

  private statements(count: number, depth: number, logs = true): string[] {
    const outer = { variables: this.variables, indices: this.indices, numbers: this.numbers };
    const out: string[] = [];
    for (let i = 0; i < count; i++) out.push(...this.statement(depth, logs));
    if (depth > 0) ({ variables: this.variables, indices: this.indices, numbers: this.numbers } = outer);
    return out;
  }

  private statement(depth: number, logs: boolean): string[] {
    if (this.chance(0.35)) return this.positions(depth, logs);
    const choice = this.int(depth > 1 ? 15 : 24);
    switch (choice) {
      case 0:
      case 1:
      case 2: {
        const type = this.pick<Type>(["P", "P", "U", "U", "P[]"]);
        const mutable = this.chance(0.3);
        const line = `${mutable ? "let" : "const"} ${this.name("v")}: ${type} = ${this.value(type)};`;
        this.variables = [...this.variables, { name: `v${this.counter - 1}`, type, mutable }];
        return [line];
      }
      case 3:
      case 4:
      case 5:
        return [`${this.place("P")}.${this.pick(["x", "y"])} ${this.pick(["=", "+="])} ${1 + this.int(90)};`];
      case 6:
        return [`${this.place("U")}.at = ${this.value("P")};`];
      case 7: {
        const mutable = this.variables.filter((variable) => variable.mutable);
        if (mutable.length === 0) return [];
        const { name, type } = this.pick(mutable);
        return [`${name} = ${this.value(type)};`];
      }
      case 8: {
        if (this.loops > 0) return [];
        const type = this.pick<"P" | "U">(["P", "P", "U"]);
        return [`${this.place(`${type}[]`)}.push(${this.value(type)});`];
      }
      case 9: {
        const array = this.place(this.pick<Type>(["P[]", "U[]"]));
        return [this.pick([`${array}.pop();`, `${array}.shift();`, `${array}.splice(${this.int(2)}, 1);`, `${array}.reverse();`])];
      }
      case 10: {
        const type = this.pick<"P" | "U">(["P", "U"]);
        return [`${this.place(`${type}[]`)}[${this.index()}] = ${this.value(type)};`];
      }
      case 11: {
        const array = this.place("P[]");
        const temporary = this.name("t");
        const [i, j] = [this.index(), this.index()];
        return [`const ${temporary}: P = ${array}[${i}]!;`, `${array}[${i}] = ${array}[${j}]!;`, `${array}[${j}] = ${temporary};`];
      }
      case 12:
        return logs ? [`log.push(${this.place("P")}.x);`] : [];
      case 13: {
        const helper = this.helpers.length === 0 ? null : this.pick(this.helpers);
        if (helper === null || this.loops > 0) return [];
        return [`${this.callOf(helper)};`];
      }
      case 14: {
        const array = this.place("P[]");
        return this.loops > 0 ? [] : [`${array}[${array}.length] = ${this.value("P")};`];
      }
      case 15:
      case 16:
        return [`if (${this.place("P")}.x > ${this.int(6)}) {`, ...this.statements(1 + this.int(2), depth + 1, logs), ...(this.chance(0.5) ? ["} else {", ...this.statements(1 + this.int(2), depth + 1, logs)] : []), "}"];
      case 17: {
        const array = this.place(this.pick<Type>(["P[]", "U[]"]));
        const index = this.name("i");
        this.loops++;
        const before = this.indices;
        this.indices = [...before, index];
        const body = this.statements(1 + this.int(3), depth + 1, logs);
        this.indices = before;
        this.loops--;
        return [`for (let ${index}: i32 = 0; ${index} < ${array}.length; ${index}++) {`, ...body, "}"];
      }
      case 18: {
        const type = this.pick<"P" | "U">(["P", "U"]);
        const array = this.place(`${type}[]`);
        const item = this.name("e");
        const before = this.variables;
        this.loops++;
        this.variables = [...before, { name: item, type, mutable: false }];
        const body = this.statements(1 + this.int(3), depth + 1, logs);
        this.variables = before;
        this.loops--;
        return this.chance(0.3) ? [`${array}.forEach((${item}) => {`, ...body, "});"] : [`for (const ${item} of ${array}) {`, ...body, "}"];
      }
      case 19: {
        const fn = this.name("f");
        const body = this.statements(1 + this.int(2), depth + 1, logs);
        return [`const ${fn} = (): void => {`, ...body, "};", ...this.statements(this.int(2), depth + 1, logs), `${fn}();`];
      }
      case 20: {
        const unit = this.place("U");
        return this.chance(0.5) ? [`${unit}.alt = ${this.value("P")};`] : [`${unit}.alt = undefined;`];
      }
      case 21:
        return [`if (${this.place("U")}.alt !== undefined) {`, ...this.statements(1, depth + 1, logs), "}"];
      case 22: {
        // A stored function that reads, and sometimes writes, what it captured.
        const fn = this.name("g");
        const outer = { variables: this.variables, indices: this.indices, numbers: this.numbers };
        this.numbers = [];
        // The value of a variable that is assigned later cannot be captured.
        this.variables = outer.variables.filter(({ name, mutable }) => !mutable || name.startsWith("g"));
        this.indices = [];
        const body = this.chance(0.5) ? [`${this.place("P")}.x += 1;`] : [];
        const captured = this.place("P");
        ({ variables: this.variables, indices: this.indices, numbers: this.numbers } = outer);
        return [`const ${fn}: (() => i32)[] = [() => {`, ...body, `return ${captured}.x;`, "}];", ...this.statements(this.int(2), depth + 1, logs), ...(logs ? [`log.push(${fn}[0]!());`] : [])];
      }
      default: {
        const found = this.name("v");
        const array = this.place("P[]");
        return [`const ${found} = ${array}.find(${this.predicate()});`, `if (${found} !== undefined) ${found}.y += ${1 + this.int(20)};`];
      }
    }
  }

  /**
   * Operations that move elements, and positions in other forms than a constant or the counter
   * of a loop: what is known of a position has to be changed or forgotten with each of them.
   */
  private positions(depth: number, logs: boolean): string[] {
    const array = this.place("P[]");
    switch (this.int(depth > 1 ? 14 : 19)) {
      case 0: {
        const name = this.name("k");
        this.numbers = [...this.numbers, name];
        return [`let ${name}: i32 = ${this.int(3)};`];
      }
      case 1:
      case 2:
        return this.numbers.length === 0 ? [] : [`${this.pick(this.numbers)} ${this.pick(["=", "+=", "-="])} ${this.int(2)};`];
      case 3:
        return this.loops > 0 ? [] : [`${array}.unshift(${this.value("P")});`];
      case 4:
        return [`${array}.splice(${this.position()}, ${this.int(3)}${this.loops > 0 ? "" : this.pick(["", `, ${this.value("P")}`, `, ${this.value("P")}, ${this.value("P")}`])});`];
      case 5: {
        const removed = this.name("r");
        this.variables = [...this.variables, { name: removed, type: "P", mutable: false }];
        return [`const ${removed}: P = ${this.pick([`${array}.pop()`, `${array}.shift()`, `${array}.splice(${this.position()}, ${1 + this.int(2)})[0]`])}!;`];
      }
      case 6:
        return this.loops > 0 ? [] : [`${array}[${array}.length] = ${array}[${array}.length - ${1 + this.int(2)}]!;`];
      case 7:
        // A swap-remove.
        return [`${array}[${this.index()}] = ${array}[${array}.length - 1]!;`, `${array}.pop();`];
      case 8: {
        const got = this.name("v");
        this.variables = [...this.variables, { name: got, type: "P", mutable: false }];
        const unit = this.place("U");
        const k = this.numbers.length === 0 ? null : this.pick(this.numbers);
        const late = k === null ? [] : [`pick(${array}, ${k}, ${k} += 1)`, `pick(${array}, ${k}, ${k} = 0)`];
        return [`const ${got}: P = ${this.pick([`through(${this.pick(["(u) => u.at", "(u) => u.tags[1]!", "(u) => ({ ...u.at })"])}, ${unit})`, `getters[${this.int(3)}]!(${unit})`, `take${this.id}(${this.int(3)})()`, ...late])};`];
      }
      case 9: {
        const before = this.name("h");
        const unit = this.place("U");
        return [`const ${before} = ${unit}.alt;`, `${unit}.alt ??= ${this.value("P")};`, ...(logs ? [`log.push(${before} === undefined ? 0 : 1);`] : [])];
      }
      case 10:
        return [`${array}.sort(${this.comparator()});`];
      case 11: {
        const sorted = this.name("v");
        this.variables = [...this.variables, { name: sorted, type: "P[]", mutable: false }];
        return [`const ${sorted}: P[] = ${array}.toSorted(${this.comparator()});`];
      }
      case 12:
      case 13: {
        // Only functions read the numbers of a record: what they read is known from their summaries.
        const numbers = this.place("i32[]");
        const grows = this.loops > 0 ? [] : [`${numbers}.push(${this.int(9)});`];
        return [this.pick([`${numbers}[${this.index()}] = ${this.int(9)};`, `write(${numbers}, ${this.index()}, ${this.int(9)});`, `${numbers}.pop();`, `${this.place("U")}.ns = ${this.value("i32[]")};`, ...grows])];
      }
      case 14:
      case 15: {
        // The variable has another value in each round.
        const k = this.name("k");
        const before = this.indices;
        this.indices = [...before, k];
        this.loops++;
        const body = this.statements(2 + this.int(2), depth + 1, logs);
        this.loops--;
        this.indices = before;
        return this.chance(0.5) ? [`for (const ${k} of [0, 1]) {`, ...body, "}"] : [`[1, 0].forEach((${k}) => {`, ...body, "});"];
      }
      case 16: {
        const [first, second] = [this.name("s"), this.name("s")];
        return [`const ${first} = put${this.id}(${this.int(3)}), ${second} = put${this.id}(${this.int(3)});`, `${first}(${this.value("P")});`, ...this.statements(this.int(2), depth + 1, logs), `${second}(${this.value("P")});`];
      }
      case 17: {
        const item = this.name("e");
        return [`for (const ${item} of ${array} as X[]) ${this.chance(0.3) ? `${item}.x = ${this.int(9)};` : logs ? `log.push(${item}.x);` : ";"}`];
      }
      default: {
        // The function assigns the variable its argument is made of.
        if (this.numbers.length === 0) return [];
        const k = this.pick(this.numbers);
        const fn = this.name("f");
        const got = this.name("v");
        this.variables = [...this.variables, { name: got, type: "P", mutable: false }];
        return [`const ${fn} = (at: i32): P => {`, `${k} = ${this.int(3)};`, `return ${array}[at]!;`, "};", `const ${got}: P = ${fn}(${k});`];
      }
    }
  }

  // Expressions

  /**
   * The comparisons of one sort agree with each other, and what they write is the same however
   * often and in which order they run: the result of any other comparator is not defined.
   */
  private comparator(): string {
    return this.pick([
      "(a, b) => a.x - b.x",
      "(a, b) => b.y - a.y",
      `(a, b) => (gp${this.id}.x < 4 ? a.x - b.x : b.x - a.x)`,
      "(a, b) => { a.y = 1; b.y = 1; return a.x - b.x; }",
    ]);
  }

  /** A position that counts from the end when it is negative. */
  private position(): string {
    return this.chance(0.5) ? String(this.int(5) - 3) : this.numbers.length > 0 && this.chance(0.7) ? `${this.pick(this.numbers)}${this.pick(["", " - 1", " - 2"])}` : this.index();
  }

  private index(): string {
    if (this.numbers.length > 0 && this.chance(0.3)) return this.pick(this.numbers);
    const index = this.indices.length > 0 && this.chance(0.6) ? this.pick(this.indices) : null;
    if (index !== null) return index;
    return String(this.int(this.chance(0.8) ? 2 : 3));
  }

  private callOf({ name, params }: Helper): string {
    this.nesting++;
    const args = params.map((type) => this.value(type));
    this.nesting--;
    return `${name}(${args.join(", ")})`;
  }

  /** A test of one record, which sometimes writes it, and sometimes changes an array. */
  private predicate(): string {
    const test = `q.x > ${this.int(5)}`;
    if (this.chance(0.6)) return `(q) => ${test}`;
    const array = this.place("P[]");
    const write = this.chance(0.5) ? `q.y += ${1 + this.int(20)}; ` : "";
    const change = this.chance(0.5) ? this.pick([`${array}.pop(); `, `${array}.reverse(); `, `${array}[${this.index()}] = ${this.fresh("P")}; `]) : "";
    return `(q) => { ${write}${change}return ${test}; }`;
  }

  /** A new array whose elements are those of another one, or a new object with the same fields. */
  private shared(type: Type): string {
    const array = this.place("P[]");
    switch (type) {
      case "P":
        return `{ ...${this.place("P")} }`;
      case "U":
        return this.chance(0.5) ? `{ ...${this.place("U")} }` : `{ ...${this.place("U")}, at: ${this.value("P")} }`;
      case "P[]":
        return this.pick([`${array}.slice(0, 2)`, `[...${array}]`, `${array}.filter(${this.predicate()})`, `${this.place("U[]")}.map((w) => w.at)`]);
      case "U[]":
        return `[...${this.place("U[]")}]`;
      case "i32[]":
        return `[...${this.place("i32[]")}]`;
    }
  }

  /** Something that names an object that exists. */
  private place(type: Type): string {
    const named = this.variables.filter((variable) => variable.type === type);
    if (named.length > 0 && this.chance(0.6)) return this.pick(named).name;
    switch (type) {
      case "P":
        return this.chance(0.5) ? `${this.place("U")}.at` : this.elementOf("P[]");
      case "U":
        return this.elementOf("U[]");
      case "P[]":
        return `${this.place("U")}.tags`;
      case "U[]":
        return `gs${this.id}`;
      case "i32[]":
        return `${this.place("U")}.ns`;
    }
  }

  private elementOf(type: "P[]" | "U[]"): string {
    const array = this.place(type);
    if (this.chance(0.15)) return `${array}.at(${this.position()})!`;
    return this.chance(0.25) ? `${array}[${array}.length - 1]!` : `${array}[${this.index()}]!`;
  }

  private value(type: Type): string {
    const makers = this.loops > 0 || this.nesting > 0 ? [] : this.helpers.filter((helper) => helper.result === type);
    if (makers.length > 0 && this.chance(0.3)) return this.callOf(this.pick(makers));
    if (this.chance(0.12)) return this.shared(type);
    return this.chance(0.45) ? this.place(type) : this.fresh(type);
  }

  private fresh(type: Type): string {
    switch (type) {
      case "P":
        return `{ x: ${this.int(9)}, y: ${this.int(9)} }`;
      case "U": {
        const at = this.variables.length > 0 && this.chance(0.4) ? this.value("P") : this.fresh("P");
        return `{ n: ${this.int(9)}, at: ${at}, tags: ${this.fresh("P[]")}, ns: ${this.variables.length > 0 && this.chance(0.3) ? this.place("i32[]") : this.fresh("i32[]")} }`;
      }
      case "P[]":
        return `[${Array.from({ length: 3 + this.int(2) }, () => (this.variables.length > 0 && this.chance(0.2) ? this.value("P") : this.fresh("P"))).join(", ")}]`;
      case "i32[]":
        return `[${this.int(9)}, ${this.int(9)}]`;
      case "U[]":
        return `[${this.fresh("U")}, ${this.fresh("U")}, ${this.fresh("U")}]`;
    }
  }
}

/** Statements that log every number below a variable. */
function dump(name: string, type: Type): readonly string[] {
  switch (type) {
    case "P":
      return [`log.push(${name}.x);`, `log.push(${name}.y);`];
    case "U":
      return [...dump(`${name}.at`, "P"), ...dump(`${name}.tags`, "P[]"), `log.push(altOf(${name}));`, `log.push(sumOf(${name}));`, `log.push(countOf(${name}));`];
    case "P[]":
      return [`for (const q of ${name}) { log.push(q.x); log.push(q.y); }`, "log.push(-1);"];
    case "i32[]":
      return [`for (const n of ${name}) log.push(n);`, "log.push(-3);"];
    case "U[]":
      return [`for (const w of ${name}) {`, ...dump("w", "U"), "}"];
  }
}
