// The comparator of a sort calls a function that uses the array.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Card {
  rank: i32;
}

const cards: Card[] = [{ rank: 2 }, { rank: 1 }];

function addCard(): void {
  if (cards.length < 3) cards.push({ rank: 9 });
}

export function case_added(): i32 {
  cards.sort((a, b) => {
    addCard(); // @error MT7030 "`cards` is used while it is being sorted"
    return a.rank - b.rank;
  });
  return cards.length;
}

const raise = (): void => {
  cards[0]!.rank += 10;
};

export function case_written(): i32 {
  cards.sort((a, b) => {
    raise(); // @error MT7030 "`cards` is used while it is being sorted"
    return a.rank - b.rank;
  });
  return cards[0]!.rank;
}

const count = (list: readonly Card[]): i32 => list.length;

export function case_read(): i32 {
  const own: Card[] = [{ rank: 2 }, { rank: 1 }];
  own.sort((a, b) => a.rank - b.rank + count(own)); // @error MT7030 "`own` is used while it is being sorted"
  return own[0]!.rank;
}
