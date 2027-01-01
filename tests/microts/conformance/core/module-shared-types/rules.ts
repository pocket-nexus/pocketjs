import type { i32 } from "@pocketjs/framework/solid/std";
import { Team, type Move, type Piece } from "./model.ts";

const SIZE: i32 = 4;

export function allowed(piece: Piece, move: Move): boolean {
  if (move.kind === "pass") return true;
  const column: i32 = piece.at.column + move.dx;
  const row: i32 = piece.at.row + move.dy;
  return column >= 0 && column < SIZE && row >= 0 && row < SIZE;
}

export function play(piece: Piece, move: Move): boolean {
  if (!allowed(piece, move)) return false;
  if (move.kind === "step") {
    piece.at.column += move.dx;
    piece.at.row += move.dy;
  }
  return true;
}

export const other = (team: Team): Team => (team === Team.Red ? Team.Blue : Team.Red);
