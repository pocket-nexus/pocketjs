import type { i32 } from "@pocketjs/framework/solid/std";

export enum Team {
  Red = "red",
  Blue = "blue",
}

export interface Piece {
  team: Team;
  at: { column: i32; row: i32 };
}

export type Move = { kind: "step"; dx: i32; dy: i32 } | { kind: "pass" };
