// Random programs of the core language in the text form of MIR, for comparing what a
// program does before and after a pass. They are well typed and well scoped; they may
// trap, and in the phase "owned" they may break the ownership discipline, which the
// interpreter reports when it runs them.

import type { MirPhase } from "../../../microts/compiler/mir/nodes.ts";
import { moduleState } from "./kit.ts";

type Type = "i32" | "bool" | "Point" | "[i32; 3]" | "[i32]";

interface Local {
  readonly id: number;
  readonly type: Type;
  readonly binding: "value" | "ref" | "mut";
  /** It can be assigned. */
  readonly writable: boolean;
}

interface Loop {
  readonly label: number;
  readonly continues: boolean;
}

/** `f` takes two integers; `log` makes the order of effects observable. The same seed gives the same program. */
export function randomProgram(seed: number, phase: Extract<MirPhase, "view-lowered" | "repr-selected" | "owned">): string {
  return moduleState("struct Point { x: i32, y: i32 }\ncap %host host\nexport fn f = @f", new RandomFn(seed, phase).text(), phase)
    .replace("return singleton<main>", `${stateOf(phase, "count")} = 3i32\n${stateOf(phase, "items")} = array<i32>[1i32, 2i32, 4i32]\nreturn singleton<main>`)
    .replace("return singleton<other>", `${stateOf(phase, "total")} = 5i32\nreturn singleton<other>`);
}

function stateOf(phase: MirPhase, cell: "count" | "items" | "total"): string {
  const unit = cell === "total" ? "other" : "main";
  return phase === "view-lowered" ? `cell(${cell} @ singleton<${unit}>, raw)` : `cap(%${unit}).unit(singleton<${unit}>).cell(${cell})`;
}

class RandomFn {
  private state: number;
  private readonly lines: string[] = [];
  private locals: Local[] = [
    { id: 0, type: "i32", binding: "value", writable: true },
    { id: 1, type: "i32", binding: "value", writable: false },
  ];
  private loops: Loop[] = [];
  private nextLocal = 2;
  private nextLabel = 0;
  private readonly read: string;

  constructor(
    seed: number,
    private readonly phase: MirPhase,
  ) {
    this.state = seed * 2654435761 + 1;
    this.read = phase === "owned" ? "copy" : "read";
  }

  text(): string {
    this.block(4 + this.below(8), 0);
    const count = stateOf(this.phase, "count");
    return `
fn @log(_0: i32) -> i32 role=function {
  eval rt host.log(${this.borrow("_0")}) : unit
  ${count} = add ${this.read} ${count}, ${this.read} _0
  return ${this.read} ${count}
}
fn @grow(_0: &mut i32, _1: i32) -> i32 role=function {
  _0 = add ${this.read} _0, ${this.read} _1
  return ${this.read} _0
}
fn @sum(_0: & Point) -> i32 role=function {
  let _1: i32 = add ${this.read} _0.x, ${this.read} _0.y
  return ${this.read} _1
}
fn @f(mut _0: i32, _1: i32) -> i32 role=function {
${this.lines.join("\n")}
return ${this.int()}
}`;
  }

  // Choices

  private below(n: number): number {
    // mulberry32
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  }

  private pick<T>(items: readonly [T, ...T[]]): T {
    return items[this.below(items.length)] ?? items[0];
  }

  // Places and operands

  private borrow(place: string): string {
    return this.phase === "owned" ? `&${place}` : `read ${place}`;
  }

  private borrowMut(place: string): string {
    return this.phase === "owned" ? `&mut ${place}` : `read ${place}`;
  }

  private index(length: number): string {
    const locals = this.locals.filter(({ type }) => type === "i32");
    const local = this.below(3) === 0 ? locals[this.below(locals.length)] : undefined;
    return local === undefined ? `${this.below(8) === 0 ? length : this.below(length)}i32` : `${this.read} _${local.id}`;
  }

  /** The places that hold an integer, or those that can be assigned. */
  private intPlace(writable: boolean): string {
    const places = this.locals
      .filter((local) => !writable || local.writable)
      .flatMap(({ id, type }) => {
        if (type === "i32") return [`_${id}`];
        if (type === "Point") return [`_${id}.x`, `_${id}.y`];
        return type === "bool" ? [] : [`_${id}[${this.index(3)}]`];
      });
    places.push(stateOf(this.phase, "count"), stateOf(this.phase, "total"), `${stateOf(this.phase, "items")}[${this.index(3)}]`);
    return places[this.below(places.length)] ?? "_0";
  }

  private int(): string {
    return this.below(4) === 0 ? `${this.below(5) - 1}i32` : `${this.read} ${this.intPlace(false)}`;
  }

  private localOf(type: Type, writable = false): string | null {
    const fitting = this.locals.filter((local) => local.type === type && (!writable || local.writable));
    const local = fitting[this.below(Math.max(fitting.length, 1))];
    return local === undefined ? null : `_${local.id}`;
  }

  private bool(): string {
    const local = this.localOf("bool");
    return local === null || this.below(5) === 0 ? this.pick(["true", "false"]) : `${this.read} ${local}`;
  }

  private value(type: Type): string {
    const local = this.localOf(type);
    switch (type) {
      case "i32":
        return this.pick([
          () => this.int(),
          () => `${this.pick(["add", "sub", "mul", "bitXor"])} ${this.int()}, ${this.int()}`,
          () => `${this.pick(["neg", "bitNot"])} ${this.int()}`,
          () => `call @log(${this.int()})`,
          () => `call @grow(${this.borrowMut(this.intPlace(true))}, ${this.int()})`,
          () => `rt num.idiv(${this.int()}, ${this.int()}) : i32`,
          () => `replace ${this.intPlace(true)} with ${this.int()}`,
          () => `take ${this.intPlace(true)}`,
          () => (this.localOf("Point") === null ? this.int() : `call @sum(${this.borrow(this.localOf("Point") ?? "")})`),
        ])();
      case "bool":
        return this.pick([() => this.bool(), () => `not ${this.bool()}`, () => `${this.pick(["lt", "eq", "ge"])} ${this.int()}, ${this.int()}`])();
      case "Point":
        return local !== null && this.below(2) === 0 ? `${this.read} ${local}` : `make struct Point {x = ${this.int()}, y = ${this.int()}}`;
      case "[i32; 3]":
        return local !== null && this.below(2) === 0 ? `${this.read} ${local}` : `make fixed [i32; 3] {${this.int()}, ${this.int()}, ${this.int()}}`;
      // The array of a program is the state alone.
      case "[i32]":
        return `array<i32>[${this.int()}, ${this.int()}, ${this.int()}]`;
    }
  }

  // Statements

  /** The locals and the loops a nested block adds are gone after it. */
  private block(statements: number, depth: number): void {
    const { locals, loops } = this;
    this.locals = [...locals];
    for (let i = 0; i < statements; i++) this.statement(depth);
    if (depth > 0) {
      this.locals = locals;
      this.loops = loops;
    }
  }

  private nested(head: string, depth: number, tail = "}"): void {
    this.lines.push(`${head} {`);
    this.block(this.below(4), depth + 1);
    this.lines.push(tail);
  }

  private declare(type: Type, binding: Local["binding"], writable: boolean): { readonly id: number; readonly text: string } {
    const id = this.nextLocal++;
    const mark = binding === "value" ? "" : binding === "ref" ? "& " : "&mut ";
    const name = this.below(3) === 0 ? `:v${id}` : "";
    this.locals.push({ id, type, binding, writable: writable || binding === "mut" });
    return { id, text: `${writable && binding === "value" ? "mut " : ""}_${id}${name}: ${mark}${type}` };
  }

  private let(): void {
    const type = this.pick<Type>(["i32", "i32", "i32", "i32", "bool", "Point", "[i32; 3]"]);
    const value = this.value(type);
    this.lines.push(`let ${this.declare(type, "value", this.below(4) === 0).text} = ${value}`);
  }

  private reference(): void {
    const mutable = this.below(2) === 0;
    const place = this.intPlace(mutable);
    this.lines.push(`let ${this.declare("i32", mutable ? "mut" : "ref", false).text} = ref ${mutable ? "mut " : ""}${place}`);
  }

  /** A local that gets its value in both branches, as a conditional expression is lowered. */
  private choice(depth: number): void {
    const cond = this.bool();
    const { id, text } = this.declare("i32", "value", false);
    const chosen = this.locals.pop();
    this.lines.push(`let ${text}`);
    const branch = (tail: string) => {
      this.block(this.below(2), depth + 1);
      this.lines.push(`_${id} = ${this.value("i32")}`, tail);
    };
    this.lines.push(`if ${cond} {`);
    branch("} else {");
    branch("}");
    if (chosen !== undefined) this.locals.push(chosen);
  }

  private loop(depth: number): void {
    const label = this.nextLabel++;
    const { locals, loops } = this;
    this.locals = [...locals];
    this.loops = [...loops, { label, continues: true }];
    if (this.below(2) === 0) {
      const from = this.pick(["0i32", "-1i32"]);
      const { text } = this.declare("i32", "value", false);
      this.nested(`for 'l${label} ${text} in ${this.below(2) === 0 ? "reverse " : ""}range(${from}, 2i32)`, depth);
    } else {
      const source = stateOf(this.phase, "items");
      const array = this.below(2) === 0 ? null : this.localOf("[i32; 3]");
      const mutable = array === null && this.below(2) === 0;
      const { text } = this.declare("i32", mutable ? "mut" : "ref", false);
      this.nested(`for 'l${label} ${text} in each ${mutable ? this.borrowMut(source) : this.borrow(array ?? source)}`, depth);
    }
    this.locals = locals;
    this.loops = loops;
  }

  private jump(): void {
    const target = this.loops[this.below(Math.max(this.loops.length, 1))];
    if (target === undefined || this.below(3) === 0) this.lines.push(this.below(4) === 0 ? "trap unreachable" : `return ${this.int()}`);
    else this.lines.push(`${target.continues && this.below(2) === 0 ? "continue" : "break"} 'l${target.label}`);
  }

  private statement(depth: number): void {
    const deep = depth >= 3;
    const choice = this.below(20);
    if (choice < 9) return this.let();
    if (choice < 12) return void this.lines.push(`${this.intPlace(true)} = ${this.value("i32")}`);
    if (choice === 12) return this.reference();
    if (choice === 13) return void this.lines.push(`eval ${this.value("i32")}`);
    if (deep) return depth > 0 && this.below(3) === 0 ? this.jump() : this.let();
    if (choice === 14) return this.choice(depth);
    if (choice === 15) return this.loop(depth);
    if (choice === 16) {
      const label = this.nextLabel++;
      const { loops } = this;
      this.loops = [...loops, { label, continues: false }];
      this.nested(`block 'l${label}`, depth);
      this.loops = loops;
      return;
    }
    if (choice === 17 && depth > 0) return this.jump();
    if (choice === 18) return this.nested("block", depth);
    this.nested(`if ${this.bool()}`, depth);
  }
}
