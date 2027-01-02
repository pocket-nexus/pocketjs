// Random source programs that build objects from parts of other objects: views of a narrower
// type, literals and spreads. The object is read, handed to functions that read it, keep a
// part of it, keep all of it or write the state it was built from. Between the building and a
// use, the program writes the places the parts came from. A part has to stay what it was when
// the object was built.

import { Choices, STD } from "./source-choices.ts";

const DECLARATIONS = `interface Home { city: string; zip: i32 }
interface User { id: i32; name: string; home: Home; tags: string[] }
interface Named { name: string }
interface Card { readonly name: string; readonly city: string; readonly n: i32 }
interface Pair { readonly left: Named; readonly right: string }
const users: User[] = [{ id: 1, name: "ann", home: { city: "x", zip: 1 }, tags: ["a"] }, { id: 2, name: "bob", home: { city: "y", zip: 2 }, tags: [] }];
const log: string[] = [];
const cards: Card[] = [];
let last: string = "none";
function size(who: Named): i32 { return who.name.length; }
function greet(who: Named): string { return "hi " + who.name; }
function nameOf(who: Named): string { return who.name; }
function cityOf(home: Home): string { return home.city; }
function both(a: Named, b: Named): string { return a.name + "+" + b.name; }
function renameAll(who: Named, to: string): string { for (const u of users) u.name = to; return who.name; }
function replaceLast(card: Card): string { last = card.city + "!"; return card.name + card.city + card.n; }
function remember(card: Card): void { last = card.name; }
function keep(card: Card): void { cards.push(card); }
function shown(card: Card): string { if (card.n > 2) return card.city; return card.name; }
function through(card: Card): string { return shown(card) + size(card); }
function pairOf(pair: Pair): string { return pair.left.name + pair.right; }
`;

const inside = (lines: readonly string[]): readonly string[] => lines.map((line) => `  ${line}`);

export function randomObjectSource(seed: number): string {
  return new Generator(new Choices(seed)).program();
}

interface Scope {
  readonly texts: readonly string[];
  readonly cards: readonly string[];
  readonly users: readonly string[];
}

class Generator {
  private counter = 0;
  private budget: number;

  constructor(private readonly choices: Choices) {
    this.budget = 5 + choices.below(12);
  }

  program(): string {
    const body = this.block({ texts: [], cards: [], users: [] }, 0);
    return `${STD}${DECLARATIONS}export function case_0(): { out: string[]; users: User[]; cards: Card[]; log: string[]; last: string } {
  const out: string[] = [];
  let i: i32 = ${this.choices.below(2)};
${inside(body).join("\n")}
  return { out, users, cards, log, last };
}
`;
  }

  private fresh(prefix: string): string {
    return `${prefix}${this.counter++}`;
  }

  private block(outer: Scope, depth: number): readonly string[] {
    const lines: string[] = [];
    let scope = outer;
    const count = 2 + this.choices.below(depth === 0 ? 7 : 4);
    for (let n = 0; n < count && this.budget > 0; n++) {
      this.budget--;
      const { added, text } = this.statement(scope, depth);
      lines.push(...text);
      scope = { texts: [...scope.texts, ...(added.texts ?? [])], cards: [...scope.cards, ...(added.cards ?? [])], users: [...scope.users, ...(added.users ?? [])] };
    }
    for (const card of scope.cards.slice(outer.cards.length)) if (this.choices.chance(60)) lines.push(`out.push(${card}.${this.choices.chance(50) ? "name" : "city"});`);
    for (const text of scope.texts.slice(outer.texts.length)) if (this.choices.chance(60)) lines.push(`out.push(${text});`);
    return lines;
  }

  private user({ users }: Scope): string {
    const { choices } = this;
    return users.length > 0 && choices.chance(60) ? choices.pick(users) : `users[${choices.pick(["0", "1", "i"])}]!`;
  }

  private text(scope: Scope): string {
    const { choices } = this;
    if (scope.texts.length > 0 && choices.chance(25)) return choices.pick(scope.texts);
    if (scope.cards.length > 0 && choices.chance(25)) return `${choices.pick(scope.cards)}.${choices.chance(50) ? "name" : "city"}`;
    switch (choices.below(5)) {
      case 0:
        return "last";
      case 1:
        return `${this.user(scope)}.home.city`;
      case 2:
        return `"${this.fresh("w")}"`;
      default:
        return `${this.user(scope)}.name`;
    }
  }

  private card(scope: Scope): string {
    const { choices } = this;
    if (scope.cards.length > 0 && choices.chance(20)) return `{ ...${choices.pick(scope.cards)}, n: ${choices.below(5)} }`;
    if (scope.cards.length > 0 && choices.chance(15)) return `{ ...${choices.pick(scope.cards)}, name: ${this.text(scope)} }`;
    return `{ name: ${this.text(scope)}, city: ${this.text(scope)}, n: ${choices.chance(50) ? `${this.user(scope)}.id` : choices.below(5)} }`;
  }

  /** What a function can be given: an object in scope, one that is built for the call, or a wider one. */
  private named(scope: Scope): string {
    const { choices } = this;
    if (scope.cards.length > 0 && choices.chance(35)) return choices.pick(scope.cards);
    return choices.chance(55) ? this.user(scope) : `{ name: ${this.text(scope)} }`;
  }

  private cardOrNew(scope: Scope): string {
    return scope.cards.length > 0 && this.choices.chance(65) ? this.choices.pick(scope.cards) : this.card(scope);
  }

  private statement(scope: Scope, depth: number): { readonly text: readonly string[]; readonly added: Partial<Scope> } {
    const { choices } = this;
    const only = (...text: string[]) => ({ text, added: {} });
    switch (choices.below(depth < 2 ? 18 : 14)) {
      case 0:
      case 1:
      case 2: {
        const name = this.fresh("c");
        return { text: [`const ${name}: Card = ${this.card(scope)};`], added: { cards: [name] } };
      }
      case 3: {
        const name = this.fresh("t");
        return { text: [`const ${name} = ${choices.pick(["nameOf", "greet"])}(${this.named(scope)});`], added: { texts: [name] } };
      }
      case 4:
        return only(`out.push(${choices.pick(["shown", "through", "replaceLast"])}(${this.cardOrNew(scope)}));`);
      case 5:
        return only(`out.push("" + size(${this.named(scope)}) + both(${this.named(scope)}, ${this.named(scope)}));`);
      case 6:
        return only(`out.push(renameAll(${scope.cards.length > 0 && choices.chance(40) ? choices.pick(scope.cards) : `{ name: ${this.text(scope)} }`}, "${this.fresh("n")}"));`);
      case 7:
        return only(`${choices.chance(50) ? "keep" : "remember"}(${this.cardOrNew(scope)});`);
      case 8:
      case 9:
        return only(`${this.user(scope)}.name = ${this.text(scope)};`);
      case 10:
        return only(choices.chance(50) ? `last = ${this.text(scope)};` : `${this.user(scope)}.home.city = ${this.text(scope)};`);
      case 11:
        return only(choices.chance(50) ? "i = 1 - i;" : `log.push(${this.text(scope)});`);
      case 12: {
        const left = scope.cards.length > 0 && choices.chance(40) ? choices.pick(scope.cards) : `{ name: ${this.text(scope)} }`;
        return only(`out.push(pairOf({ left: ${left}, right: ${this.text(scope)} }));`);
      }
      case 13:
        return only(`out.push(cityOf({ city: ${this.text(scope)}, zip: ${choices.below(9)} }));`);
      case 14:
      case 15: {
        const each = this.fresh("u");
        return only(`for (const ${each} of users) {`, ...inside(this.block({ ...scope, users: [...scope.users, each] }, depth + 1)), "}");
      }
      case 16:
        return only(`if (${choices.pick(["i === 0", "last.length > 3", "users[0]!.name.length > 2"])}) {`, ...inside(this.block(scope, depth + 1)), "}");
      default: {
        const turn = this.fresh("k");
        return only(`for (let ${turn}: i32 = 0; ${turn} < 2; ${turn}++) {`, ...inside(this.block(scope, depth + 1)), "}");
      }
    }
  }
}
