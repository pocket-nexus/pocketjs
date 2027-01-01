// A method that returns `this` returns the object it was called on, so a chain writes that object.
import type { i32 } from "@pocketjs/framework/solid/std";

class Tally {
  total: i32 = 0;
  parts: i32[] = [];

  add(amount: i32): Tally {
    this.total += amount;
    this.parts.push(amount);
    return this;
  }

  addPositive(amount: i32): Tally {
    if (amount <= 0) return this;
    this.total += amount;
    return this;
  }

  twice(): Tally {
    return this.add(this.total);
  }

  text(): string {
    return `${this.total}=${this.parts.join("+")}`;
  }
}

export function case_local(): string {
  const tally = new Tally();
  tally.add(1).add(2);
  tally.add(3);
  return tally.text();
}

export function case_field(): string {
  const game: { name: string; tally: Tally } = { name: "g", tally: new Tally() };
  game.tally.add(5).add(6);
  return `${game.name} ${game.tally.text()}`;
}

export function case_element(): string[] {
  const tallies: Tally[] = [new Tally(), new Tally()];
  for (let i: i32 = 0; i < tallies.length; i++) tallies[i]!.add(i).add(10);
  return tallies.map((tally) => tally.text());
}

export function case_temporary(): string {
  return new Tally().add(1).add(2).text();
}

export function case_temporary_field(): i32 {
  return new Tally().add(4).add(5).total;
}

export function case_temporary_gets_a_name(): string {
  const tally = new Tally().add(7);
  tally.add(8);
  return tally.text();
}

export function case_result_is_the_receiver(): string[] {
  const tally = new Tally();
  const same = tally.add(1);
  same.add(2);
  tally.add(3);
  return [tally.text(), same.text()];
}

export function case_result_is_written(): i32[] {
  const tally = new Tally();
  tally.add(1).total = 50;
  tally.add(2).parts[0] = 9;
  return [tally.total, ...tally.parts];
}

export function case_two_returns(): i32 {
  const tally = new Tally();
  tally.addPositive(3).addPositive(-5).addPositive(4);
  return tally.total;
}

export function case_method_returns_a_chain(): string {
  const tally = new Tally();
  tally.add(2).twice().twice().add(1);
  return tally.text();
}

// The argument of the second call is read after the first call.
export function case_argument_reads_the_receiver(): string {
  const tally = new Tally();
  tally.add(5).add(tally.total).add(tally.total);
  return tally.text();
}

export function case_chain_as_argument(): string[] {
  const inner = new Tally();
  const outer = new Tally();
  outer.add(inner.add(1).add(2).total).add(inner.add(3).total);
  return [outer.text(), inner.text()];
}

const shared = new Tally();

export function case_module_variable(): string {
  shared.add(1).add(1);
  shared.twice();
  return shared.text();
}

export function case_module_variable_keeps_the_writes(): string {
  return shared.add(100).text();
}
