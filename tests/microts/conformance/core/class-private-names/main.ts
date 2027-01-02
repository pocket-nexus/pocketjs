// Members with a `#` name: fields, methods, accessors and static members.
import type { i32 } from "@pocketjs/framework/solid/std";

class Account {
  static #opened: i32 = 0;
  #balance: i32;
  #log: string[] = [];
  // A property and a private name with the same letters are two fields.
  balance: string = "hidden";

  constructor(readonly owner: string, start: i32) {
    this.#balance = start;
    Account.#opened += 1;
    this.#note("open");
  }

  deposit(amount: i32): this {
    this.#balance += amount;
    this.#note(`+${amount}`);
    return this;
  }

  get total(): i32 { return this.#balance; }
  get #isLow(): boolean { return this.#balance < 10; }
  set #limit(value: i32) { if (this.#balance > value) this.#balance = value; }

  cap(value: i32): boolean {
    this.#limit = value;
    return this.#isLow;
  }

  // A private name is private to the class and not to the instance.
  richer(other: Account | undefined): boolean {
    return this.#balance > (other === undefined ? 0 : other.#balance);
  }

  take(from: Account): void {
    this.#balance += from.#balance;
    from.#balance = 0;
    from.#note("taken");
  }

  history(): string { return this.#log.join(" "); }

  static opened(): i32 { return Account.#opened; }
  static #pair(a: i32, b: i32): Account[] { return [new Account("a", a), new Account("b", b)]; }
  static both(): Account[] { return Account.#pair(1, 2); }

  #note(text: string): void { this.#log.push(text); }
}

export function case_field(): i32 {
  return new Account("x", 5).deposit(3).deposit(4).total;
}

export function case_method(): string {
  return new Account("x", 5).deposit(3).history();
}

export function case_accessors(): [boolean, i32, boolean, i32] {
  const account = new Account("x", 50);
  const first = account.cap(20);
  const after = account.total;
  return [first, after, account.cap(4), account.total];
}

export function case_other_instance(): [i32, i32, string, boolean, boolean] {
  const a = new Account("a", 1);
  const b = new Account("b", 2);
  a.take(b);
  return [a.total, b.total, b.history(), a.richer(b), b.richer(undefined)];
}

export function case_static(): i32 {
  const before = Account.opened();
  Account.both();
  return Account.opened() - before;
}

// A private name has no text: it is no property.
export function case_text(): Account[] {
  return Account.both();
}

export function case_copy(): { balance: string; owner: string } {
  const { ...copy } = new Account("c", 1);
  return copy;
}

export function case_spread(): { balance: string; owner: string; n: i32 } {
  return { ...new Account("d", 1), n: 1 };
}

// The type of a private field can depend on the type parameter of the class.
class Cache<T> {
  #items: T[] = [];
  #make: (key: i32) => T;
  hits: i32 = 0;

  constructor(make: (key: i32) => T) { this.#make = make; }

  get(key: i32): T {
    const known = this.#items[key];
    if (known !== undefined) {
      this.hits += 1;
      return known;
    }
    const made = this.#make(key);
    if (key === this.#items.length) this.#items.push(made);
    return made;
  }
}

export function case_generic(): [string, string, string, i32] {
  const cache = new Cache<string>((key) => `v${key}`);
  return [cache.get(0), cache.get(0), cache.get(1), cache.hits];
}

// The same private name in two classes, and equal fields.
class Left { #n: i32 = 1; read(): string { return `left ${this.#n}`; } }
class Right { #n: i32 = 2; read(): string { return `right ${this.#n}`; } }

export function case_same_name(): [string, string, Left, Right] {
  const left = new Left();
  const right = new Right();
  return [left.read(), right.read(), left, right];
}

// The modifiers `private` and `protected` belong to the type checker: the fields are properties.
class Vault {
  private secret: i32 = 7;
  protected level: i32 = 2;

  constructor(readonly name: string) {}

  sum(): i32 { return this.secret + this.level; }
}

export function case_modifiers(): i32 {
  return new Vault("a").sum();
}

// @differs: the guest copies every own property; native value {name:"a"}
export function case_modifiers_spread(): { name: string } {
  return { ...new Vault("a") };
}
