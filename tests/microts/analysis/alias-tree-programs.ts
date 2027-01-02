// Random programs over records that contain records of their own type, directly and through
// one of another type, with functions that call themselves for the parts of their argument.
// A path into such a record can have any length, so the analysis states most of what it knows
// with paths that stand for everything below an object. A variable is read at its end to a
// depth that no path of the analysis has.

import { random, type RandomModule } from "./alias-programs.ts";

const TYPES = `interface A { n: i32; as: A[]; bs: B[]; left?: A; }
interface B { n: i32; as: A[]; bs: B[]; mate?: B; }
const logA = (a: A, d: i32, log: i32[]): void => { log.push(a.n); if (d <= 0) return; for (const c of a.as) logA(c, d - 1, log); log.push(-1); for (const c of a.bs) logB(c, d - 1, log); if (a.left !== undefined) { log.push(-2); logA(a.left, d - 1, log); } };
const logB = (b: B, d: i32, log: i32[]): void => { log.push(b.n); if (d <= 0) return; for (const c of b.as) logA(c, d - 1, log); log.push(-3); for (const c of b.bs) logB(c, d - 1, log); if (b.mate !== undefined) { log.push(-4); logB(b.mate, d - 1, log); } };
`;

type Node = "A" | "B";
type Type = Node | "A[]" | "B[]";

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

export function randomTreeModule(seed: number, count: number): RandomModule {
  const lines = TYPES.trimEnd().split("\n");
  const cases: { name: string; from: number; to: number }[] = [];
  for (let i = 0; i < count; i++) {
    const text = new Generator(random(seed * 1000 + i), String(i)).program().trimEnd().split("\n");
    cases.push({ name: `case${i}`, from: lines.length + 1, to: lines.length + text.length });
    lines.push(...text);
  }
  return { source: `${lines.join("\n")}\n`, cases };
}

class Generator {
  private counter = 0;
  private variables: readonly Variable[] = [];
  private helpers: readonly Helper[] = [];
  /** The function whose body is made: it can call itself, one level deeper. */
  private self: Helper | null = null;
  /** Arrays do not grow while a loop runs over one, so that it ends. */
  private loops = 0;
  private nesting = 0;

  constructor(
    private readonly next: () => number,
    private readonly id: string,
  ) {}

  program(): string {
    const root: Variable = { name: `g${this.id}`, type: "A", mutable: true };
    const out = [`let g${this.id}: A = ${this.tree("A", 2)};`];
    for (let i = 1 + this.int(3); i > 0; i--) out.push(this.helper(root));
    this.variables = [root];
    const body = ["const log: i32[] = [];"];
    for (const [name, type] of [["a", "A"], ["b", "B"], ["as", "A[]"]] as const) {
      body.push(`let ${name}: ${type} = ${type === "A[]" ? `[${this.tree("A", 1)}, ${this.tree("A", 1)}]` : this.tree(type, 2)};`);
      this.variables = [...this.variables, { name, type, mutable: true }];
    }
    body.push(...this.statements(2 + this.int(5), 0));
    for (const { name, type } of this.variables) body.push(type === "A" || type === "B" ? `log${type}(${name}, 5, log);` : `for (const c of ${name}) log${type === "A[]" ? "A" : "B"}(c, 4, log);`);
    out.push(`export function case${this.id}(): i32[] {`, ...body, "return log;", "}");
    return out.join("\n");
  }

  /** A function that ends its recursion at a depth it gets as an argument. */
  private helper(root: Variable): string {
    const params = Array.from({ length: 1 + this.int(2) }, (): Variable => ({ name: this.name("p"), type: this.pick<Type>(["A", "A", "B", "A[]"]), mutable: false }));
    const result = this.chance(0.5) ? this.pick<Type>(["A", "B"]) : null;
    const name = `h${this.id}_${this.helpers.length}`;
    const own: Helper = { name, params: params.map(({ type }) => type), result };
    this.variables = [root, ...params];
    const end = result === null ? "" : ` ${this.value(result)}`;
    this.self = own;
    const body = this.statements(1 + this.int(3), 1);
    const last = result === null ? [] : [`return ${this.value(result)};`];
    this.self = null;
    this.helpers = [...this.helpers, own];
    return [`function ${name}(${params.map((param) => `${param.name}: ${param.type}`).join(", ")}, d: i32): ${result ?? "void"} {`, `if (d <= 0) return${end};`, ...body, ...last, "}"].join("\n");
  }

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

  private statements(count: number, depth: number): string[] {
    const outer = this.variables;
    const out: string[] = [];
    for (let i = 0; i < count; i++) out.push(...this.statement(depth));
    if (depth > 0) this.variables = outer;
    return out;
  }

  private statement(depth: number): string[] {
    const node = this.pick<Node>(["A", "A", "B"]);
    switch (this.int(depth > 2 ? 12 : 18)) {
      case 0:
      case 1:
      case 2:
        return [`${this.place(node)}.n ${this.pick(["=", "+="])} ${1 + this.int(90)};`];
      case 3:
      case 4: {
        const type = this.pick<Type>(["A", "A", "B", "A[]"]);
        const name = this.name("v");
        const mutable = this.chance(0.2);
        const value = this.value(type);
        this.variables = [...this.variables, { name, type, mutable }];
        return [`${mutable ? "let" : "const"} ${name}: ${type} = ${value};`];
      }
      case 5:
        return [`${this.place(`${node}[]`)}[${this.int(2)}] = ${this.value(node)};`];
      case 6:
        return this.loops > 0 ? [] : [`${this.place(`${node}[]`)}.push(${this.value(node)});`];
      case 7:
        return [`${this.place("A")}.left = ${this.value("A")};`];
      case 8:
        return [`${this.place("B")}.mate = ${this.value("B")};`];
      case 9: {
        // The object moves to another place, or comes back after a call.
        const got = this.name("v");
        const array = this.place(`${node}[]`);
        this.variables = [...this.variables, { name: got, type: node, mutable: false }];
        return [`const ${got}: ${node} = ${array}.${this.pick(["pop()", "shift()"])}!;`, ...(this.loops === 0 && this.chance(0.5) ? [...this.call(), `${array}.push(${got});`] : [])];
      }
      case 10: {
        const mutable = this.variables.filter((variable) => variable.mutable);
        if (mutable.length === 0) return [];
        const { name, type } = this.pick(mutable);
        return [`${name} = ${this.value(type)};`];
      }
      case 11: {
        const array = this.place(`${node}[]`);
        const held = this.name("t");
        return [`const ${held}: ${node} = ${array}[0]!;`, `${array}[0] = ${array}[1]!;`, `${array}[1] = ${held};`];
      }
      case 12:
      case 13: {
        const item = this.name("c");
        const array = this.place(`${node}[]`);
        const before = this.variables;
        this.loops++;
        this.variables = [...before, { name: item, type: node, mutable: false }];
        const body = this.statements(1 + this.int(3), depth + 1);
        this.variables = before;
        this.loops--;
        return [`for (const ${item} of ${array}) {`, ...body, "}"];
      }
      case 14:
        return [`if (${this.place(node)}.n > ${this.int(6)}) {`, ...this.statements(1 + this.int(2), depth + 1), "}"];
      default:
        return this.call();
    }
  }

  private call(): string[] {
    const known = this.self === null ? this.helpers : [...this.helpers, this.self, this.self];
    return known.length === 0 ? [] : [`${this.callOf(this.pick(known))};`];
  }

  private callOf(helper: Helper): string {
    this.nesting++;
    const args = helper.params.map((type) => this.value(type));
    this.nesting--;
    return `${helper.name}(${[...args, this.self === null ? String(1 + this.int(3)) : "d - 1"].join(", ")})`;
  }

  /** Something that names an object that exists in most runs. */
  private place(type: Type, depth = 0): string {
    const named = this.variables.filter((variable) => variable.type === type);
    if (named.length > 0 && (depth > 2 || this.chance(0.45))) return this.pick(named).name;
    if (type === "A[]" || type === "B[]") return `${this.place(this.pick<Node>(depth > 1 ? ["A"] : ["A", "A", "B"]), depth + 1)}.${type === "A[]" ? "as" : "bs"}`;
    return `${this.place(type === "A" ? "A[]" : "B[]", depth + 1)}[${this.int(2)}]!`;
  }

  private value(type: Type): string {
    const known = this.nesting > 0 ? [] : [...this.helpers, ...(this.self === null ? [] : [this.self])].filter(({ result }) => result === type);
    if (known.length > 0 && this.chance(0.4)) return this.callOf(this.pick(known));
    if (this.chance(0.15)) return type === "A" || type === "B" ? `{ ...${this.place(type)} }` : `[...${this.place(type)}]`;
    if (this.chance(0.35)) return this.place(type);
    return type === "A" || type === "B" ? this.record(type) : `[${this.record(type === "A[]" ? "A" : "B")}, ${this.record(type === "A[]" ? "A" : "B")}]`;
  }

  /** A new object, which can have objects that exist inside it. */
  private record(type: Node): string {
    const list = (node: Node): string => (this.chance(0.3) ? `[${this.place(node)}, ${this.tree(node, 0)}]` : this.chance(0.3) ? this.place(`${node}[]`) : `[${this.tree(node, 0)}, ${this.tree(node, 0)}]`);
    return `{ n: ${this.int(9)}, as: ${list("A")}, bs: ${list("B")} }`;
  }

  /** A new object with objects of its own down to the depth. */
  private tree(type: Node, depth: number): string {
    const list = (node: Node, count: number): string => (depth === 0 ? "[]" : `[${Array.from({ length: count }, () => this.tree(node, depth - 1)).join(", ")}]`);
    return `{ n: ${this.int(9)}, as: ${list("A", 2)}, bs: ${list("B", 2)} }`;
  }
}
