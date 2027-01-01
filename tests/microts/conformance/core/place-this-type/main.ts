// A method with the return type `this` returns the object it was called on.
import type { i32 } from "@pocketjs/framework/solid/std";

class Query {
  table: string;
  filters: string[] = [];
  count: i32 = 0;

  constructor(table: string) {
    this.table = table;
  }

  where(filter: string): this {
    this.filters.push(filter);
    return this;
  }

  limit(count: i32): this {
    if (count < 0) return this;
    this.count = count;
    return this;
  }

  whereBoth(first: string, second: string): this {
    return this.where(first).where(second);
  }

  text(): string {
    return `${this.table}[${this.filters.join("&")}]${this.count}`;
  }
}

export function case_chain_on_a_local(): string {
  const query = new Query("users");
  query.where("a").limit(3).where("b");
  query.limit(-1).limit(4);
  return query.text();
}

export function case_chain_on_a_new_object(): string {
  return new Query("items").where("x").limit(1).text();
}

export function case_new_object_gets_a_name(): string {
  const query = new Query("rows").where("x");
  query.where("y");
  const same = query.limit(2);
  same.count += 5;
  return `${query.text()} ${same.text()}`;
}

export function case_method_returns_a_chain(): string {
  const query = new Query("q");
  query.whereBoth("1", "2").whereBoth("3", "4").limit(9);
  return query.text();
}

export function case_field_and_element(): string[] {
  const view: { main: Query; more: Query[] } = { main: new Query("m"), more: [new Query("n"), new Query("o")] };
  view.main.where("a").where("b");
  view.more[1]!.where("c").limit(8);
  return [view.main.text(), ...view.more.map((query) => query.text())];
}

class Stack<T> {
  items: T[] = [];

  add(item: T): this {
    this.items.push(item);
    return this;
  }
}

export function case_generic_class(): string {
  const names = new Stack<string>().add("a").add("b");
  const numbers = new Stack<i32>();
  numbers.add(1).add(2).items.push(3);
  return `${names.items.join("")} ${numbers.items.join("")}`;
}
