// Random source programs that read elements at positions the program computes and store to
// them again, and loops that keep parts of the elements they go over. Between a read and a
// store the position, the array and its length can change, in the function or in one it
// calls. What was read has to stay what it was.

import { Choices, STD } from "./source-choices.ts";

const DECLARATIONS = `interface Row { title: string; tag: string; n: i32 }
const names: string[] = ["a", "b", "c"];
let rows: Row[] = [{ title: "r", tag: "t", n: 1 }, { title: "s", tag: "u", n: 2 }];
const at: { head: i32; text: string } = { head: 0, text: "x" };
function bump(): void { at.head = (at.head + 1) % names.length; }
function grow(): void { names.push("g" + names.length); }
function drop(): void { if (names.length > 2) names.pop(); }
function swapIn(i: i32, text: string): string { const old = names[i]!; names[i] = text; return old; }
function retitle(row: Row, text: string): void { row.title = text; }
`;

const inside = (lines: readonly string[]): readonly string[] => lines.map((line) => `  ${line}`);

export function randomSlotSource(seed: number): string {
  return new Generator(new Choices(seed)).program();
}

class Generator {
  private counter = 0;
  private budget: number;
  private tested: string | null = null;

  constructor(private readonly choices: Choices) {
    this.budget = 6 + choices.below(14);
  }

  program(): string {
    const body = this.block([], null, 0);
    return `${STD}${DECLARATIONS}export function case_0(): { out: string[]; names: string[]; rows: Row[]; head: i32 } {
  const out: string[] = [];
  let kept: Row[] = [];
  let i: i32 = ${this.choices.below(2)};
${inside(body).join("\n")}
  for (const row of kept) out.push(row.title + row.n);
  return { out, names, rows, head: at.head };
}
`;
  }

  private fresh(prefix: string): string {
    return `${prefix}${this.counter++}`;
  }

  /** `texts` are the names of strings in scope, and `row` the element a loop is at. */
  private block(texts: readonly string[], row: string | null, depth: number): readonly string[] {
    const lines: string[] = [];
    const known = [...texts];
    const count = 2 + this.choices.below(depth === 0 ? 8 : 4);
    for (let n = 0; n < count && this.budget > 0; n++) {
      this.budget--;
      lines.push(...this.statement(known, row, depth));
    }
    for (const text of known.slice(texts.length)) if (this.choices.chance(80)) lines.push(`out.push(${text});`);
    return lines;
  }

  private position(): string {
    const { choices } = this;
    return choices.pick(["0", "1", "i", "i", "i", "at.head", "at.head", "(i + 1) % 2", "(at.head + 1) % 3", "names.length - 1"]);
  }

  /** Often the test of before, whose outcome can be another one by now. */
  private condition(row: string | null): string {
    const { choices } = this;
    if (this.tested !== null && choices.chance(45)) return this.tested;
    const test = this.test(row);
    if (row === null) this.tested = test;
    return test;
  }

  private test(row: string | null): string {
    const { choices } = this;
    const own = row === null ? [] : [`${row}.n > 1`, `${row}.title === "s"`, `${row}.n % 2 === 0`];
    return choices.pick([...own, "i < names.length", "at.head < 2", "i === 0", "names.length > 3", `names[${this.position()}]! !== ""`, "out.length % 2 === 0"]);
  }

  private text(known: readonly string[], row: string | null): string {
    const { choices } = this;
    if (known.length > 0 && choices.chance(35)) return choices.pick(known);
    if (row !== null && choices.chance(50)) return `${row}.${choices.chance(70) ? "title" : "tag"}`;
    if (choices.chance(30)) return `names[${this.position()}]!`;
    if (choices.chance(20)) return `rows[${this.choices.below(2)}]!.title`;
    return `"${this.fresh("w")}"`;
  }

  private statement(known: string[], row: string | null, depth: number): readonly string[] {
    const { choices } = this;
    const name = this.fresh("v");
    const kind = choices.below(depth < 3 ? 17 : 12);
    switch (kind) {
      case 0:
      case 1:
      case 2: {
        const position = this.position();
        known.push(name);
        const store = `names[${choices.chance(75) ? position : this.position()}] = ${this.text(known.slice(0, -1), row)};`;
        const between = choices.chance(30) ? this.change() : [];
        return [`const ${name} = names[${position}]!;`, ...between, ...(choices.chance(80) ? [store] : [])];
      }
      case 3:
        known.push(name);
        return [`const ${name} = rows[${choices.below(2)}]!.title;`, ...(choices.chance(60) ? [`rows[${choices.below(2)}]!.title = ${this.text(known.slice(0, -1), row)};`] : [])];
      case 4:
        known.push(name);
        return [`const ${name} = swapIn(${this.position()}, ${this.text(known.slice(0, -1), row)});`];
      case 5:
        known.push(name);
        return [`const ${name} = at.text;`, ...(choices.chance(70) ? [`at.text = ${this.text(known.slice(0, -1), row)};`] : [])];
      case 6:
      case 7:
        return this.change();
      case 8:
        return [`names[${this.position()}] = ${this.text(known, row)};`];
      case 9:
        return row === null ? [`retitle(rows[${choices.below(2)}]!, ${this.text(known, row)});`] : [`kept.push({ title: ${row}.title, tag: ${this.text(known, row)}, n: ${row}.n + 1 });`];
      case 10:
        return row === null ? ["rows = kept.length > 1 ? kept : rows;", "kept = [];"] : [`kept.push({ ...${row}, n: ${row}.n * 2 });`];
      case 11:
        if (row !== null && choices.chance(50)) return [choices.chance(50) ? `${row}.n += 1;` : `${row}.title = ${this.text(known, row)};`];
        return row === null ? [`i = (i + 1) % 2;`] : [`if (${this.condition(row)}) ${choices.chance(70) ? "continue" : "break"};`];
      case 12:
        return [`if (${this.condition(row)}) {`, ...inside(this.block(known, row, depth + 1)), ...(choices.chance(50) ? ["} else {", ...inside(this.block(known, row, depth + 1))] : []), "}"];
      case 13:
      case 14: {
        const each = this.fresh("r");
        const replaces = row === null && choices.chance(50) ? ["rows = [{ title: \"new\", tag: \"n\", n: 3 }, { title: \"s\", tag: \"m\", n: 4 }];"] : [];
        return [`for (const ${each} of rows) {`, ...inside(this.block(known, each, depth + 1)), "}", ...replaces];
      }
      case 15: {
        const turn = this.fresh("k");
        return [`for (let ${turn}: i32 = 0; ${turn} < 2; ${turn}++) {`, ...inside(this.block(known, null, depth + 1)), "}"];
      }
      default: {
        if (row !== null) return [`out.push(${this.text(known, row)});`];
        const each = this.fresh("r");
        const other = choices.pick([each, `{ title: ${this.text(known, each)}, tag: ${each}.tag, n: 0 }`, `{ ...${each}, tag: ${each}.title }`]);
        return [`rows = rows.map((${each}) => (${this.condition(each)} ? { ...${each}, n: ${each}.n + 1 } : ${other}));`];
      }
    }
  }

  private change(): readonly string[] {
    return [this.choices.pick(["i = (i + 1) % 2;", "i = 1 - i;", "at.head = (at.head + 1) % 2;", "bump();", "grow();", "drop();", "names.push(\"p\");", "at.head = i;"])];
  }
}
