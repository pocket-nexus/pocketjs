import type { i32 } from "@pocketjs/framework/solid/std";
import { Team, type Move, type Piece } from "./model.ts";
import { allowed, other, play } from "./rules.ts";

const start = (team: Team): Piece => ({ team, at: { column: 0, row: 0 } });

export function case_enum_across_modules(): Team[] {
  return [other(Team.Red), other(Team.Blue)];
}

export function case_union_across_modules(): boolean[] {
  const moves: Move[] = [{ kind: "pass" }, { kind: "step", dx: -1, dy: 0 }, { kind: "step", dx: 3, dy: 3 }];
  const piece = start(Team.Red);
  return moves.map((move) => allowed(piece, move));
}

export function case_mutation_across_modules(): Piece {
  const piece = start(Team.Blue);
  let played: i32 = 0;
  for (let i: i32 = 0; i < 5; i++) if (play(piece, { kind: "step", dx: 1, dy: 0 })) played++;
  play(piece, { kind: "step", dx: 0, dy: played });
  return piece;
}

// A type with the same fields under another name.
interface Token {
  team: Team;
  at: { column: i32; row: i32 };
}

export function case_same_structure_other_name(): boolean {
  const token: Token = { team: Team.Red, at: { column: 3, row: 3 } };
  return allowed(token, { kind: "step", dx: 0, dy: 1 });
}
