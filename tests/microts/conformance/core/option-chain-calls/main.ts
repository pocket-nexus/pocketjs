import type { i32 } from "@pocketjs/framework/solid/std";

interface Track {
  title: string;
  play?: (from: i32) => string;
}

interface Album {
  name: string;
  tracks: Track[];
  cover?: { sizes: i32[] };
}

interface Shelf {
  current?: Album;
  find?: (name: string) => Album | undefined;
}

const album: Album = {
  name: "one",
  tracks: [{ title: "intro", play: (from) => `intro@${from}` }, { title: "silent" }],
  cover: { sizes: [64, 128] },
};
const full: Shelf = { current: album, find: (name) => (name === "one" ? album : undefined) };
const empty: Shelf = {};

export function case_element_after_chain(): (string | undefined)[] {
  return [full.current?.tracks[1]?.title, full.current?.tracks[2]?.title, empty.current?.tracks[0]?.title];
}

export function case_call_after_element(): (string | undefined)[] {
  return [full.current?.tracks[0]?.play?.(3), full.current?.tracks[1]?.play?.(3), empty.current?.tracks[0]?.play?.(3)];
}

export function case_result_of_a_call(): (string | undefined)[] {
  return [full.find?.("one")?.name, full.find?.("two")?.name, empty.find?.("one")?.name];
}

export function case_optional_element(): (i32 | undefined)[] {
  return [full.current?.cover?.sizes[1], full.find?.("one")?.cover?.sizes?.[5], empty.current?.cover?.sizes[0]];
}

export function case_method_of_an_array(): (string | undefined)[] {
  const join = (shelf: Shelf): string | undefined => shelf.current?.tracks.map((track) => track.title).join("+");
  return [join(full), join(empty)];
}

export function case_rest_of_the_chain_is_skipped(): i32[] {
  let calls: i32 = 0;
  const index = (): i32 => {
    calls += 1;
    return 0;
  };
  const first = empty.current?.tracks[index()]?.play?.(index());
  const skipped = calls;
  const second = full.current?.tracks[index()]?.play?.(index());
  return [skipped, calls, first === undefined ? 1 : 0, second?.length ?? -1];
}

class Deck {
  plays: i32 = 0;

  start(amount: i32): i32 {
    this.plays += amount;
    return this.plays;
  }
}

export function case_method_of_an_instance(): (i32 | undefined)[] {
  const room: { deck?: Deck } = { deck: new Deck() };
  const bare: { deck?: Deck } = {};
  const first = room.deck?.start(2);
  const second = room.deck?.start(3);
  return [first, second, bare.deck?.start(1)];
}

export function case_write_through_a_call(): i32[] {
  const state: { queue?: i32[] } = {};
  state.queue?.push(1);
  state.queue = [];
  state.queue?.push(2);
  return state.queue;
}
