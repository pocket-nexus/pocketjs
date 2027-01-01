// An absent value is false. A present value is tested by its own type; an object is true.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

interface Player {
  name?: string;
  score?: i32;
  ready?: boolean;
  items?: string[];
  rank?: Rank;
  home?: { x: i32 };
}

enum Rank {
  None,
  Gold,
}

const empty: Player = {};
const zeros: Player = { name: "", score: 0, ready: false, items: [], rank: Rank.None, home: { x: 0 } };
const filled: Player = { name: "ada", score: 3, ready: true, items: ["a"], rank: Rank.Gold, home: { x: 1 } };
const players: Player[] = [empty, zeros, filled];

export function case_string(): string[] {
  return players.map((player) => (player.name ? player.name : "?"));
}

export function case_number(): i32[] {
  const score = (player: Player): i32 => {
    if (player.score) return player.score;
    return -1;
  };
  return players.map((player) => score(player));
}

export function case_boolean(): boolean[] {
  return players.map((player) => !player.ready);
}

export function case_array(): i32[] {
  return players.map((player) => (player.items ? player.items.length : -1));
}

export function case_object(): boolean[] {
  return players.map((player) => !!player.home);
}

export function case_numeric_enum(): boolean[] {
  return players.map((player) => !player.rank);
}

export function case_and(): i32 {
  let ready: i32 = 0;
  for (const player of players) if (player.name && player.score && player.ready) ready++;
  return ready;
}

export function case_or(): i32 {
  let listed: i32 = 0;
  for (const player of players) if (player.score || player.items) listed++;
  return listed;
}

export function case_function(): string[] {
  const call = (action?: () => string): string => {
    if (action) return action();
    return "nothing";
  };
  return [call(), call(() => "done")];
}

export function case_float(): string[] {
  const show = (ratio: f64 | undefined): string => (ratio ? `${ratio}` : "-");
  return [show(undefined), show(0), show(NaN), show(0.5)];
}
