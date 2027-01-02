// A function may return an element or a field of its argument; the result names the same object.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Account {
  id: i32;
  balance: i32;
  notes: string[];
}

interface Bank {
  accounts: Account[];
  vault: { gold: i32 };
}

const bank = (): Bank => ({
  accounts: [
    { id: 1, balance: 10, notes: [] },
    { id: 2, balance: 20, notes: [] },
  ],
  vault: { gold: 5 },
});

function find(accounts: Account[], id: i32): Account | undefined {
  return accounts.find((account) => account.id === id);
}

export function case_optional_result(): Account[] {
  const state = bank();
  const account = find(state.accounts, 2);
  if (account !== undefined) account.balance += 5;
  return state.accounts;
}

export function case_absent_result(): Account[] {
  const state = bank();
  const account = find(state.accounts, 7);
  if (account) account.balance = 0;
  return state.accounts;
}

function first(accounts: Account[]): Account {
  return accounts[0]!;
}

export function case_element(): Account {
  const state = bank();
  const account = first(state.accounts);
  account.notes.push("vip");
  account.balance *= 2;
  return state.accounts[0]!;
}

function richest(accounts: Account[]): i32 {
  let best: i32 = 0;
  for (let i: i32 = 1; i < accounts.length; i++) if (accounts[i]!.balance > accounts[best]!.balance) best = i;
  return best;
}

export function case_index_result(): i32[] {
  const state = bank();
  const account = state.accounts[richest(state.accounts)]!;
  account.balance = 0;
  return state.accounts.map(({ balance }) => balance);
}

const vaultOf = (state: Bank): { gold: i32 } => state.vault;

export function case_field(): i32 {
  const state = bank();
  const vault = vaultOf(state);
  vault.gold = 50;
  return state.vault.gold;
}

export function case_result_as_argument(): i32 {
  const empty = (vault: { gold: i32 }): void => {
    vault.gold = 0;
  };
  const state = bank();
  const vault = vaultOf(state);
  empty(vault);
  return state.vault.gold;
}

class Shelf {
  rows: string[][] = [["a"], ["b"]];

  row(index: i32): string[] {
    return this.rows[index]!;
  }
}

export function case_method_result(): string[] {
  const shelf = new Shelf();
  const row = shelf.row(1);
  row.push("c");
  return shelf.rows.map((cells) => cells.join(""));
}
