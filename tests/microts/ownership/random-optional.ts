// Random programs about parameters that can be absent: a flag and an object that the callee
// writes, and an option that it reads. The functions test the flag or the option in several
// ways, hand both on to each other, and write state their argument can come from. What a
// call gets is an object of a local, of an element or of a cell, a stored option, or nothing.

import { Choices } from "./source-choices.ts";
import { MAIN as M, stateProgram } from "./state.ts";

const FUNCTIONS = 3;

/** Statements that use the object; `#` is a fresh local. */
const WITH_OBJECT: readonly string[] = [
  "_1.n = add read _1.n, 1i32",
  'eval rt seq.push(read _1.tags, "w") : unit',
  "let _#: i32 = rt seq.length(read _1.tags) : i32\neval rt host.log(read _1.n, read _#) : unit",
  '_1.name = "named"',
];
const WITHOUT_OBJECT: readonly string[] = [`${M}.cell(count) = add read ${M}.cell(count), 1i32`, `eval rt host.log(read ${M}.cell(count)) : unit`];
/** What writes the state an argument can come from. Few functions have it, because it keeps a copy at every call. */
const WRITES: readonly string[] = [`${M}.cell(current).name = "changed"`, `${M}.cell(current).n = add read ${M}.cell(current).n, 10i32`];
const READS: readonly string[] = ["_# = read _0?.n", "_# = rt text.length(read _0?.name) : i32", "_# = rt seq.length(read _0?.tags) : i32"];

export function randomOptionalProgram(seed: number): string {
  return new Generator(new Choices(seed)).program();
}

class Generator {
  private next = 0;

  constructor(private readonly choices: Choices) {}

  program(): string {
    const fns: string[] = [];
    for (let i = 0; i < FUNCTIONS; i++) fns.push(this.writer(i), this.reader(i));
    return stateProgram([...fns, this.main()].join("\n"), ["f"]);
  }

  private pick(from: readonly string[]): string {
    return (from[this.choices.below(from.length)] ?? "").replaceAll("#", () => String(this.next));
  }

  /** A statement of the list, with a local of its own where it declares one. */
  private statement(from: readonly string[]): string {
    const text = this.pick(from);
    if (text.includes(`let _${this.next}`)) this.next++;
    return text;
  }

  private some(from: readonly string[], most: number): string {
    return Array.from({ length: this.choices.below(most + 1) }, () => this.statement(from)).join("\n");
  }

  /** `fn @w0(present: bool, object: &mut Item, left: i32) -> i32` */
  private writer(index: number): string {
    this.next = 3;
    const { choices } = this;
    const lines: string[] = choices.below(6) === 0 ? [this.statement(WRITES)] : [];
    let isPresent = false;
    for (let count = 1 + choices.below(4); count > 0; count--) {
      const form = choices.below(isPresent ? 3 : 7);
      if (form === 0) lines.push(this.statement(WITHOUT_OBJECT));
      else if (form === 1) lines.push(this.recursion(`@w${choices.below(FUNCTIONS)}(read _0, read _1`));
      else if (isPresent) lines.push(this.statement(WITH_OBJECT));
      else if (form === 2) lines.push(`if read _0 {\n${this.some(WITH_OBJECT, 2)}\n}`);
      else if (form === 3) lines.push(`if read _0 {\n${this.some(WITH_OBJECT, 2)}\n} else {\n${this.some(WITHOUT_OBJECT, 1)}\n}`);
      else if (form === 4) {
        const test = this.next++;
        lines.push(`let _${test}: bool = not read _0`, `if read _${test} {\n${this.some(WITHOUT_OBJECT, 1)}\n} else {\n${this.some(WITH_OBJECT, 2)}\n}`);
      } else if (form === 5) {
        const test = this.next++;
        lines.push(`let _${test}: bool = not read _0`, `if read _${test} {\nreturn -1i32\n}`);
        isPresent = true;
      } else {
        lines.push(`if read _0 {\n${this.recursion(`@w${choices.below(FUNCTIONS)}(true, read _1`)}\n}`);
      }
    }
    // One function in twelve gives the absent object a value, which the joined form has no place for.
    if (!isPresent && choices.below(12) === 0) lines.push("_1.n = 3i32");
    lines.push(isPresent ? "return read _1.n" : "return read _2");
    return `fn @w${index}(_0:present: bool, _1:object: &mut Item, _2:left: i32) -> i32 role=function {\n${lines.join("\n")}\n}`;
  }

  /** `fn @r0(object: Item?, left: i32) -> i32` */
  private reader(index: number): string {
    this.next = 3;
    const { choices } = this;
    const lines: string[] = ["let mut _2: i32 = 0i32"];
    if (choices.below(6) === 0) lines.push(this.statement(WRITES));
    for (let count = 1 + choices.below(3); count > 0; count--) {
      const form = choices.below(8);
      if (form < 2) lines.push(this.statement(WITHOUT_OBJECT));
      else if (form < 4) lines.push(this.recursion(`@r${choices.below(FUNCTIONS)}(read _0`, "_1"));
      else if (form < 7) lines.push(`match _0 exhaustive {\nsome => {\n${this.pick(READS).replace(/^_\d+/, "_2")}\n}\nnone => {\n${this.some(WITHOUT_OBJECT, 1)}\n}\n}`);
      else if (choices.below(3) === 0) lines.push(`${M}.cell(pick) = read _0`);
    }
    lines.push("return read _2");
    return `fn @r${index}(_0:object: Item?, _1:left: i32) -> i32 role=function {\n${lines.join("\n")}\n}`;
  }

  private recursion(call: string, left = "_2"): string {
    const test = this.next++;
    const less = this.next++;
    return `let _${test}: bool = gt read ${left}, 0i32\nif read _${test} {\nlet _${less}: i32 = sub read ${left}, 1i32\neval call ${call}, read _${less})\n}`;
  }

  private main(): string {
    const { choices } = this;
    this.next = 2;
    const lines = [`let mut _0: Item = call @item("own", 2i32)`, "let mut _1: i32 = 1i32"];
    for (let count = 2 + choices.below(4); count > 0; count--) lines.push(choices.below(2) === 0 ? this.written() : this.read());
    return `fn @f() -> Item role=function {\n${lines.join("\n")}\nreturn read _0\n}`;
  }

  private object(): string {
    return this.pick(["_0", "_0", `${M}.cell(current)`, `${M}.cell(items)[read _1]`, `${M}.cell(items)[0i32]`]);
  }

  private written(): string {
    const callee = `@w${this.choices.below(FUNCTIONS)}`;
    const absent = () => {
      const made = this.next++;
      return `let mut _${made}:absent: Item = rt val.default() : Item\n_1 = call ${callee}(false, read _${made}, 2i32)`;
    };
    const kept = (call: string) => `${call}\n_1 = 1i32`;
    switch (this.choices.below(4)) {
      case 0:
        return kept(absent());
      case 1: {
        const present = this.next++;
        return kept(`let mut _${present}: bool\nmatch ${M}.cell(pick) exhaustive {\nsome => {\n_${present} = true\n}\nnone => {\n_${present} = false\n}\n}
if read _${present} {\n_1 = call ${callee}(true, read ${M}.cell(pick)?, 2i32)\n} else {\n${absent()}\n}`);
      }
      default:
        return `eval call ${callee}(true, read ${this.object()}, 2i32)`;
    }
  }

  private read(): string {
    const callee = `@r${this.choices.below(FUNCTIONS)}`;
    const given = () => {
      switch (this.choices.below(5)) {
        case 0:
          return { before: "", value: "none:Item?" };
        case 1:
          return { before: "", value: `read ${M}.cell(pick)` };
        default: {
          const made = this.next++;
          const between = this.choices.below(5) === 0 ? `\n${this.pick(["_0.n = 20i32", `${M}.cell(current).n = 30i32`])}` : "";
          return { before: `let _${made}: Item? = make some Item? { read ${this.object()} }${between}\n`, value: `read _${made}` };
        }
      }
    };
    const { before, value } = given();
    return `${before}_1 = call ${callee}(${value}, 2i32)\neval rt host.log(read _1) : unit\n_1 = 1i32`;
  }
}
