// Random source programs whose calls get several places of one object: as a whole, in parts
// and as copied numbers and texts. The functions read and write parts of their parameters and
// pass them on.

import { Choices, STD } from "./source-choices.ts";

type Type = "Q" | "Q[]" | "P" | "P[]" | "i32[]" | "i32" | "string" | "[i32, string]";

const PARTS: Readonly<Record<Type, readonly (readonly [step: string, type: Type])[]>> = {
  Q: [[".p", "P"], [".ps", "P[]"], [".n", "i32"], [".ns", "i32[]"], [".s", "string"], [".t", "[i32, string]"]],
  "Q[]": [["[0]!", "Q"], ["[1]!", "Q"]],
  P: [[".n", "i32"], [".s", "string"]],
  "P[]": [["[0]!", "P"], ["[1]!", "P"]],
  "i32[]": [["[0]!", "i32"]],
  i32: [],
  string: [],
  "[i32, string]": [["[0]", "i32"], ["[1]", "string"]],
};

const PARAMS: readonly Type[] = ["Q", "Q", "Q", "P", "P", "P[]", "i32[]", "i32", "string", "[i32, string]"];

interface Named {
  readonly name: string;
  readonly type: Type;
}

export function randomArgumentsSource(seed: number): string {
  return new Generator(new Choices(seed)).program();
}

class Generator {
  private readonly functions: { readonly name: string; readonly params: readonly Type[] }[] = [];
  private counter = 0;

  constructor(private readonly choices: Choices) {}

  program(): string {
    const { choices } = this;
    const texts: string[] = [];
    for (let i = 0, count = 1 + choices.below(3); i < count; i++) {
      const params = Array.from({ length: 2 + choices.below(3) }, (_, k): Named => ({ name: `a${k}`, type: choices.pick(PARAMS) }));
      const lines = Array.from({ length: 1 + choices.below(4) }, () => this.statement(params));
      texts.push(`function f${i}(${params.map(({ name, type }) => `${name}: ${type}`).join(", ")}): i32 {\n  ${lines.join("\n  ")}\n  return ${this.number(params)};\n}`);
      this.functions.push({ name: `f${i}`, params: params.map(({ type }) => type) });
    }
    const all: Named = { name: "all", type: "Q[]" };
    const local: Named = { name: "q", type: "Q" };
    const roots = choices.pick([[all], [local], [local, all]]);
    const calls = Array.from({ length: 1 + choices.below(3) }, () => this.call(roots) ?? "").join("\n  ");
    const isLent = choices.chance(30);
    return `${STD}interface P { n: i32; s: string }
interface Q { p: P; ps: P[]; n: i32; ns: i32[]; s: string; t: [i32, string] }
const log: string[] = [];
const all: Q[] = [${valueOf(10)}, ${valueOf(20)}];
${texts.join("\n")}
function run(q: Q): void {
  ${calls}
}
export function case_0(): { log: string[]; all: Q[]; q: Q } {
  const q: Q = ${valueOf(40)};
  ${isLent ? "run(q);" : calls}
  return { log, all, q };
}
`;
  }

  /** A place of the type at or below one of the names. */
  private place(names: readonly Named[], wanted: Type): string | null {
    const found: string[] = [];
    const visit = (place: string, type: Type, depth: number): void => {
      if (type === wanted) found.push(place);
      if (depth < 4) for (const [step, of] of PARTS[type]) visit(place + step, of, depth + 1);
    };
    for (const { name, type } of names) visit(name, type, 0);
    return found.length === 0 ? null : this.choices.pick(found);
  }

  private number(names: readonly Named[]): string {
    return (this.choices.chance(70) ? this.place(names, "i32") : null) ?? String(this.choices.below(9));
  }

  private text(names: readonly Named[]): string {
    return (this.choices.chance(70) ? this.place(names, "string") : null) ?? `"k${this.choices.below(9)}"`;
  }

  private statement(names: readonly Named[]): string {
    const { choices } = this;
    const at = (type: Type) => this.place(names, type);
    const made = () => `{ n: ${this.number(names)}, s: ${this.text(names)} }`;
    for (;;) {
      const text = ((): string | null => {
        switch (choices.below(12)) {
          case 0:
          case 1: {
            const number = at("i32");
            return number && `${number} += ${this.number(names)};`;
          }
          case 2: {
            const text = at("string");
            return text && `${text} = ${this.text(names)};`;
          }
          case 3: {
            const array = at("P[]");
            return array && `${array}[${choices.below(2)}] = ${made()};`;
          }
          case 4: {
            const array = at("i32[]");
            return array && `${array}.push(${this.number(names)});`;
          }
          case 5: {
            const record = at("P");
            return record?.includes(".") === true ? `${record} = ${made()};` : null;
          }
          case 6:
            return `log.push(\`\${${this.number(names)}} \${${this.text(names)}}\`);`;
          case 7: {
            const array = at("P[]");
            const item = `x${this.counter++}`;
            return array && `for (const ${item} of ${array}) { ${this.statement([...names.filter(({ name }) => !array.startsWith(name)), { name: item, type: "P" }])} }`;
          }
          case 8: {
            const record = at("P");
            const local = `x${this.counter++}`;
            return record && `{ const ${local} = ${record}; ${this.statement([...names, { name: local, type: "P" }])} }`;
          }
          case 9: {
            const array = at("P[]");
            return array && `if (${array}.length > ${choices.below(3)}) { ${this.statement(names)} }`;
          }
          default:
            return this.call(names);
        }
      })();
      if (text !== null) return text;
    }
  }

  private call(names: readonly Named[]): string | null {
    if (this.functions.length === 0) return null;
    const { name, params } = this.choices.pick(this.functions);
    const args = params.map((type) => this.place(names, type) ?? (type === "i32" ? "2" : type === "string" ? '"z"' : null));
    if (args.includes(null)) return null;
    const call = `${name}(${args.join(", ")})`;
    const target = this.choices.chance(50) ? this.place(names, "i32") : null;
    return target === null ? `log.push(\`r\${${call}}\`);` : `${target} = ${call};`;
  }
}

function valueOf(n: number): string {
  return `{ p: { n: ${n}, s: "p${n}" }, ps: [{ n: ${n + 1}, s: "a${n}" }, { n: ${n + 2}, s: "b${n}" }], n: ${n + 3}, ns: [${n + 4}], s: "s${n}", t: [${n}, "t${n}"] }`;
}
