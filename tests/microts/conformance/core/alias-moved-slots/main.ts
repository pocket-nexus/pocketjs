// An object moves to another variable, field or element and is written there. Each object is in
// one place at every write.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Card {
  rank: i32;
  suit: string;
}

const hand = (): Card[] => [
  { rank: 9, suit: "s" },
  { rank: 2, suit: "h" },
  { rank: 5, suit: "d" },
  { rank: 7, suit: "c" },
];

const text = (cards: readonly Card[]): string => cards.map((card) => `${card.rank}${card.suit}`).join(" ");

export function case_swap_elements(): string {
  const cards = hand();
  const first = cards[0]!;
  cards[0] = cards[3]!;
  cards[3] = first;
  cards[0]!.rank = 100;
  cards[3]!.rank += 1;
  return text(cards);
}

function exchange(cards: Card[], a: i32, b: i32): void {
  const held = cards[a]!;
  cards[a] = cards[b]!;
  cards[b] = held;
  cards[a]!.rank *= 10;
  cards[b]!.rank *= 20;
}

export function case_swap_by_variable(): string {
  const cards = hand();
  exchange(cards, 1, 2);
  return text(cards);
}

// Both writes reach the one object.
export function case_swap_with_itself(): string {
  const cards = hand();
  exchange(cards, 1, 1);
  return text(cards);
}

export function case_swap_fields(): Card[] {
  const pair: { left: Card; right: Card } = { left: { rank: 1, suit: "l" }, right: { rank: 2, suit: "r" } };
  const left = pair.left;
  pair.left = pair.right;
  pair.right = left;
  pair.left.rank = 10;
  pair.right.rank = 20;
  return [pair.left, pair.right];
}

export function case_swap_variables(): i32[][] {
  let front: i32[] = [1];
  let back: i32[] = [2];
  for (let i: i32 = 0; i < 3; i++) {
    const held = front;
    front = back;
    back = held;
    front.push(i);
  }
  return [front, back];
}

export function case_last_replaces_removed(): string {
  const cards = hand();
  const at: i32 = 1;
  cards[at] = cards[cards.length - 1]!;
  cards.pop();
  cards[at]!.rank = 50;
  cards[0]!.suit = "x";
  return text(cards);
}

export function case_last_replaces_removed_with_at(): string {
  const cards = hand();
  cards[0] = cards.at(-1)!;
  cards.pop();
  cards[0]!.rank = 50;
  return text(cards);
}

export function case_last_replaces_removed_in_a_loop(): string {
  const cards = hand();
  let i: i32 = 0;
  while (i < cards.length) {
    if (cards[i]!.rank > 6) {
      cards[i] = cards[cards.length - 1]!;
      cards.pop();
      continue;
    }
    cards[i]!.rank *= 10;
    i++;
  }
  return text(cards);
}

export function case_insertion_sort(): string {
  const cards = hand();
  for (let i: i32 = 1; i < cards.length; i++) {
    const card = cards[i]!;
    let j: i32 = i - 1;
    while (j >= 0 && cards[j]!.rank > card.rank) {
      cards[j + 1] = cards[j]!;
      j--;
    }
    cards[j + 1] = card;
  }
  for (let i: i32 = 0; i < cards.length; i++) cards[i]!.rank = cards[i]!.rank * 10 + i;
  return text(cards);
}

export function case_spliced_into_another_array(): string[] {
  const from = hand();
  const to: Card[] = [];
  const card = from[2]!;
  from.splice(2, 1);
  card.rank += 1;
  to.push(card);
  to[0]!.suit = "moved";
  from[2]!.suit = "stays";
  return [text(from), text(to)];
}

export function case_last_into_another_array(): string[] {
  const from = hand();
  const to: Card[] = [];
  to.push(from[from.length - 1]!);
  from.pop();
  to[0]!.rank = 70;
  return [text(from), text(to)];
}

export function case_all_into_another_array(): string[] {
  const table: { active: Card[]; done: Card[] } = { active: hand(), done: [] };
  for (const card of table.active) table.done.push(card);
  table.active = [{ rank: 1, suit: "n" }];
  table.done[1]!.rank = 20;
  table.active[0]!.suit = "new";
  return [text(table.active), text(table.done)];
}

export function case_into_a_field(): string {
  const cards = hand();
  const player: { held: Card; score: i32 } = { held: { rank: 0, suit: "-" }, score: 0 };
  const card = cards.pop();
  if (card !== undefined) player.held = card;
  player.held.rank *= 3;
  return `${text(cards)} | ${player.held.rank}${player.held.suit}`;
}
