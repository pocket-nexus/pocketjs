// Random source programs that read, test or default an optional or narrowed part of a value
// and then keep another part of it, or the whole: in an array, in a local or as a result.
// The values are records, unions, tuples, arrays and options of each other.

import { Choices, STD } from "./source-choices.ts";

type Type =
  | { readonly kind: "number" }
  | { readonly kind: "string" }
  | { readonly kind: "array"; readonly of: Type }
  | { readonly kind: "option"; readonly of: Type }
  | { readonly kind: "tuple"; readonly of: readonly Type[] }
  | { readonly kind: "record"; readonly name: string; readonly fields: readonly Field[] }
  | { readonly kind: "union"; readonly name: string; readonly variants: readonly { readonly tag: string; readonly fields: readonly Field[] }[] };

interface Field {
  readonly name: string;
  readonly type: Type;
  readonly optional: boolean;
}

interface Part {
  readonly place: string;
  readonly type: Type;
}

/** Lines of a block. `ends`: the last one leaves the function. */
interface Uses {
  readonly lines: readonly string[];
  readonly ends: boolean;
}

const going = (...lines: readonly string[]): Uses => ({ lines, ends: false });
const inside = (lines: readonly string[]): readonly string[] => lines.map((line) => `  ${line}`);
const partOf = (place: string, { name, type, optional }: Field): Part => ({ place: `${place}.${name}`, type: optional ? { kind: "option", of: type } : type });

export function randomTakenSource(seed: number): string {
  return new Generator(new Choices(seed)).program();
}

class Generator {
  private readonly declarations: string[] = [];
  private readonly named: Type[] = [];
  /** The arrays that keep values, one for each type. */
  private readonly kept: Type[] = [];
  private result: Type | null = null;
  private counter = 0;
  private budget = 0;
  private loops = 0;
  private writes = false;

  constructor(private readonly choices: Choices) {}

  program(): string {
    const { choices } = this;
    this.writes = choices.chance(45);
    const root = choices.chance(45) ? this.union(3) : choices.chance(60) ? this.record(3) : this.type(3, true);
    const isShared = choices.chance(20);
    const functions: string[] = [];
    const calls: string[] = [];
    for (let i = 0, count = 1 + choices.below(2); i < count; i++) {
      const type: Type = root.kind !== "option" && choices.chance(15) ? { kind: "option", of: root } : root;
      this.result = choices.chance(50) ? choices.pick(partsOf(root)) : null;
      this.budget = 6 + choices.below(14);
      const { lines, ends } = this.uses("v", type);
      const last = this.result === null || ends ? [] : [`return ${this.value(this.result, 3)};`];
      functions.push([`function f${i}(v: ${textOf(type)}, out: Out): ${this.result === null ? "void" : textOf(this.result)} {`, ...inside([...lines, ...last]), "}"].join("\n"));
      const call = `f${i}(${isShared ? "shared" : choices.chance(50) ? "v" : this.value(root)}, out)`;
      calls.push(this.result !== null && choices.chance(70) ? `${this.keeper(this.result)}.push(${call});` : `${call};`);
    }
    const out = this.kept.map((type, i) => ({ name: `k${i}`, type: textOf({ kind: "array", of: type }) }));
    return `${STD}${this.declarations.join("\n")}
interface Out { n: i32; t: string; ${out.map(({ name, type }) => `${name}: ${type}`).join("; ")} }
const shared: ${textOf(root)} = ${this.value(root)};
function make(): ${textOf(root)} { return ${this.value(root)}; }
${functions.join("\n")}
export function case_0(): Out {
  const out: Out = { n: 0, t: "", ${out.map(({ name }) => `${name}: []`).join(", ")} };
  const v = make();
  ${calls.join("\n  ")}
  return out;
}
`;
  }

  private type(depth: number, withOption: boolean): Type {
    const { choices } = this;
    const at = choices.below(depth <= 0 ? 4 : 14);
    if (at < 1) return { kind: "number" };
    if (at < 4) return { kind: "string" };
    if (at < 6) return { kind: "array", of: this.type(depth - 1, choices.chance(20)) };
    if (at < 7 && withOption) return { kind: "option", of: this.type(depth - 1, false) };
    if (at < 8) return { kind: "tuple", of: [this.type(depth - 1, choices.chance(40)), this.type(depth - 1, false)] };
    if (at < 10 && this.named.length > 0) return choices.pick(this.named);
    return choices.chance(50) ? this.record(depth) : this.union(depth);
  }

  private fields(depth: number, count: number): readonly Field[] {
    return ["a", "b", "c", "d"].slice(0, count).map((name) => ({ name, type: this.type(depth - 1, false), optional: this.choices.chance(45) }));
  }

  private record(depth: number): Type {
    const fields = this.fields(depth, 2 + this.choices.below(3));
    const type: Type = { kind: "record", name: `R${this.counter++}`, fields };
    this.declarations.push(`interface ${type.name} { ${membersOf(fields)} }`);
    this.named.push(type);
    return type;
  }

  private union(depth: number): Type {
    const tags = ["x", "y", "z"].slice(0, 2 + this.choices.below(2));
    const variants = tags.map((tag) => ({ tag, fields: this.fields(depth, 1 + this.choices.below(3)) }));
    const type: Type = { kind: "union", name: `U${this.counter++}`, variants };
    this.declarations.push(`type ${type.name} = ${variants.map(({ tag, fields }) => `{ k: "${tag}"; ${membersOf(fields)} }`).join(" | ")};`);
    this.named.push(type);
    return type;
  }

  private value(type: Type, depth = 0): string {
    const { choices } = this;
    const members = (fields: readonly Field[]) => fields.filter(({ optional }) => !optional || choices.chance(65)).map(({ name, type }) => `${name}: ${this.value(type, depth + 1)}`);
    switch (type.kind) {
      case "number":
        return String(choices.below(9));
      case "string":
        return `"${choices.pick(["p", "q", "r"])}${choices.below(9)}"`;
      case "array":
        return `[${Array.from({ length: depth > 4 ? 1 : 1 + choices.below(2) }, () => this.value(type.of, depth + 1)).join(", ")}]`;
      case "option":
        return choices.chance(65) ? this.value(type.of, depth + 1) : "undefined";
      case "tuple":
        return `[${type.of.map((of) => this.value(of, depth + 1)).join(", ")}]`;
      case "record":
        return `{ ${members(type.fields).join(", ")} }`;
      case "union": {
        const { tag, fields } = choices.pick(type.variants);
        return `{ ${[`k: "${tag}"`, ...members(fields)].join(", ")} }`;
      }
    }
  }

  private keeper(type: Type): string {
    const text = textOf(type);
    const at = this.kept.findIndex((known) => textOf(known) === text);
    return `out.k${at < 0 ? this.kept.push(type) - 1 : at}`;
  }

  /** One use of the value, with what it does to the parts. */
  private use({ place, type }: Part): Uses {
    const { choices } = this;
    this.budget--;
    if (this.result !== null && textOf(type) === textOf(this.result) && choices.chance(25)) return { lines: [`return ${place};`], ends: true };
    const keep = () => (choices.chance(85) ? going(`${this.keeper(type)}.push(${place});`) : going(`${this.keeper({ kind: "array", of: type })}.push([${place}]);`));
    if (type.kind === "number") return going(`out.n += ${place};`);
    if (this.budget <= 0) return keep();
    if (choices.chance(12)) return this.inLocal(place, (name) => this.uses(name, type));
    switch (type.kind) {
      case "string":
        return choices.chance(65) ? keep() : going(choices.pick([`out.n += ${place}.length;`, `if (${place} === "p1") out.n += 3;`, `out.t += ${place};`]));
      case "array":
        return choices.chance(30) ? keep() : this.elements(place, type.of);
      case "option":
        return choices.chance(20) ? keep() : this.present(place, type.of);
      case "tuple":
        return choices.chance(25) ? keep() : this.parts(type.of.map((of, i) => ({ place: `${place}[${i}]`, type: of })));
      case "record":
        return choices.chance(20) ? keep() : this.parts(type.fields.map((field) => partOf(place, field)));
      case "union": {
        if (choices.chance(20)) return keep();
        // A test narrows a path alone.
        if (place.includes("(")) return this.inLocal(place, (name) => this.use({ place: name, type }));
        return this.variants(place, type.variants);
      }
    }
  }

  private inLocal(value: string, use: (name: string) => Uses): Uses {
    const name = `v${this.counter++}`;
    const { lines, ends } = use(name);
    return { lines: [`const ${name} = ${value};`, ...lines], ends };
  }

  private elements(place: string, of: Type): Uses {
    const { choices } = this;
    if (this.loops < 2 && choices.chance(50)) {
      const item = `x${this.counter++}`;
      this.loops++;
      const { lines } = this.uses(item, of);
      this.loops--;
      return going(`for (const ${item} of ${place}) {`, ...inside(lines), "}");
    }
    if (choices.chance(50)) return going(`if (${place}.length > 0) {`, ...inside(this.uses(`${place}[0]!`, of).lines), "}");
    return of.kind !== "option" && choices.chance(50) ? this.use({ place: `(${place}[${choices.below(3)}] ?? ${this.value(of, 3)})`, type: of }) : this.uses(`${place}[0]!`, of);
  }

  private present(place: string, of: Type): Uses {
    const { choices } = this;
    switch (choices.below(4)) {
      case 0:
        return this.use({ place: `(${place} ?? ${this.value(of, 3)})`, type: of });
      case 1:
        return going(of.kind === "string" || of.kind === "array" ? `out.n += ${place}?.length ?? 7;` : `if (${place} === undefined) out.n += 1;`);
      default: {
        const other = choices.chance(70) ? [] : ["} else {", this.result === null ? "  return;" : "  out.n += 5;"];
        return going(`if (${place} !== undefined) {`, ...inside(this.uses(place, of).lines), ...other, "}");
      }
    }
  }

  private variants(place: string, variants: readonly { readonly tag: string; readonly fields: readonly Field[] }[]): Uses {
    const { choices } = this;
    const fieldsOf = (fields: readonly Field[]) => this.parts(fields.map((field) => partOf(place, field)));
    if (choices.chance(60)) {
      const { tag, fields } = choices.pick(variants);
      return going(`if (${place}.k === "${tag}") {`, ...inside(fieldsOf(fields).lines), "}");
    }
    const cases = variants.flatMap(({ tag, fields }) => {
      const { lines, ends } = fieldsOf(fields);
      return [`  case "${tag}": {`, ...inside(inside([...lines, ...(ends ? [] : ["break;"])])), "  }"];
    });
    return going(`switch (${place}.k) {`, ...cases, "}");
  }

  /** Up to four uses of the parts, and at times a write to one of them. */
  private parts(parts: readonly Part[]): Uses {
    const uses = this.several(1 + this.choices.below(Math.min(4, parts.length + 1)), () => this.use(this.choices.pick(parts)));
    return uses.ends ? uses : going(...uses.lines, ...this.write(this.choices.pick(parts)));
  }

  private uses(place: string, type: Type): Uses {
    return this.several(1 + this.choices.below(3), () => this.use({ place, type }));
  }

  private several(count: number, use: () => Uses): Uses {
    const lines: string[] = [];
    for (let i = 0; i < count; i++) {
      const next = use();
      lines.push(...next.lines);
      if (next.ends) return { lines, ends: true };
    }
    return going(...lines);
  }

  private write({ place, type }: Part): readonly string[] {
    const { choices } = this;
    if (!this.writes || type.kind === "union" || !/^v[.[]/.test(place) || !choices.chance(35)) return [];
    if (type.kind === "option") return [`${place} = ${choices.chance(60) ? "undefined" : this.value(type.of, 3)};`];
    return [type.kind === "array" && choices.chance(60) ? `${place}.push(${this.value(type.of, 3)});` : `${place} = ${this.value(type, 3)};`];
  }
}

/** The type and those of the values in it, three levels deep. */
function partsOf(type: Type, depth = 0): readonly Type[] {
  if (depth > 3) return [];
  const below = (types: readonly Type[]) => [type, ...types.flatMap((of) => partsOf(of, depth + 1))];
  switch (type.kind) {
    case "number":
    case "string":
      return [type];
    case "array":
    case "option":
      return below([type.of]);
    case "tuple":
      return below(type.of);
    case "record":
      return below(type.fields.map((field) => field.type));
    case "union":
      return below(type.variants.flatMap(({ fields }) => fields.map((field) => field.type)));
  }
}

function textOf(type: Type): string {
  switch (type.kind) {
    case "number":
      return "i32";
    case "string":
      return "string";
    case "array":
      return type.of.kind === "option" ? `(${textOf(type.of)})[]` : `${textOf(type.of)}[]`;
    case "option":
      return `${textOf(type.of)} | undefined`;
    case "tuple":
      return `[${type.of.map(textOf).join(", ")}]`;
    case "record":
    case "union":
      return type.name;
  }
}

function membersOf(fields: readonly Field[]): string {
  return fields.map(({ name, type, optional }) => `${name}${optional ? "?" : ""}: ${textOf(type)}`).join("; ");
}
