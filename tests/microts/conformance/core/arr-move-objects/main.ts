// Elements that are objects change places; no object is written.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Card {
  rank: i32;
  suit: string;
}

const hand = (): Card[] => [
  { rank: 9, suit: "s" },
  { rank: 2, suit: "h" },
  { rank: 5, suit: "d" },
];

export function case_swap(): Card[] {
  const cards = hand();
  const first = cards[0]!;
  cards[0] = cards[2]!;
  cards[2] = first;
  return cards;
}

export function case_insertion_sort(): Card[] {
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
  return cards;
}

export function case_rotate(): Card[] {
  const cards = hand();
  const first = cards.shift();
  if (first !== undefined) cards.push(first);
  return cards;
}

export function case_deal(): i32[] {
  const deck = hand();
  const left: Card[] = [];
  const right: Card[] = [];
  let toLeft = true;
  while (deck.length > 0) {
    const card = deck.pop()!;
    if (toLeft) left.push(card);
    else right.push(card);
    toLeft = !toLeft;
  }
  return [left.length, right.length, left[1]!.rank, right[0]!.rank];
}

export function case_best(): string {
  let best = hand()[0]!;
  for (const card of hand()) if (card.rank < best.rank) best = card;
  return `${best.rank}${best.suit}`;
}
