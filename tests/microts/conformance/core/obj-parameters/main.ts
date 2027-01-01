// An object is passed by reference: the caller sees the writes of the function it calls.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Account {
  owner: string;
  balance: i32;
  log: string[];
}

const open = (owner: string): Account => ({ owner, balance: 0, log: [] });

function deposit(account: Account, amount: i32): void {
  account.balance += amount;
  account.log.push(`+${amount}`);
}

function transfer(from: Account, to: Account, amount: i32): boolean {
  if (from.balance < amount) return false;
  from.balance -= amount;
  deposit(to, amount);
  return true;
}

function summary(account: Account): string {
  return `${account.owner}: ${account.balance} (${account.log.length})`;
}

export function case_write_is_visible(): Account {
  const account = open("ada");
  deposit(account, 50);
  deposit(account, 25);
  return account;
}

export function case_two_arguments(): string[] {
  const a = open("a");
  const b = open("b");
  deposit(a, 100);
  const first = transfer(a, b, 60);
  const second = transfer(a, b, 60);
  return [summary(a), summary(b), `${first} ${second}`];
}

export function case_read_only(): string {
  const account = open("bob");
  const before = summary(account);
  deposit(account, 1);
  return `${before} ${summary(account)}`;
}

export function case_array_argument(): i32[] {
  const double = (values: i32[]): void => {
    for (let i: i32 = 0; i < values.length; i++) values[i]! *= 2;
    values.push(0);
  };
  const values: i32[] = [1, 2, 3];
  double(values);
  double(values);
  return values;
}

export function case_nested_place_argument(): Account[] {
  const accounts: Account[] = [open("a"), open("b")];
  deposit(accounts[1]!, 5);
  return accounts;
}

export function case_field_argument(): string[] {
  const append = (log: string[], line: string): void => {
    log.push(line);
  };
  const account = open("c");
  append(account.log, "opened");
  append(account.log, "closed");
  return account.log;
}

export function case_passed_through_two_calls(): i32 {
  const inner = (account: Account): void => {
    account.balance = 7;
  };
  const outer = (account: Account): void => {
    inner(account);
    account.balance += 1;
  };
  const account = open("d");
  outer(account);
  return account.balance;
}

export function case_reassigned_parameter_is_local(): i32 {
  const reset = (account: Account): i32 => {
    account = open("other");
    return account.balance;
  };
  const account = open("e");
  deposit(account, 9);
  return reset(account) * 100 + account.balance;
}

export function case_scalar_parameter_is_a_copy(): i32[] {
  const bump = (n: i32): i32 => {
    n += 1;
    return n;
  };
  const n: i32 = 1;
  return [bump(n), n];
}

export function case_writes_and_returns(): i32[] {
  const take = (values: i32[]): i32 => {
    const last = values.pop() ?? -1;
    values.unshift(last);
    return last;
  };
  const values: i32[] = [1, 2, 3];
  const taken = take(values);
  return [taken, ...values];
}
