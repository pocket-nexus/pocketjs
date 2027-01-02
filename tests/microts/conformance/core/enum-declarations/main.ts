import type { i32 } from "@pocketjs/framework/solid/std";

enum Phase {
  Idle = "idle",
  Running = "running",
  Done = "done",
}

enum Tile {
  Empty,
  Wall,
  Door,
}

enum Key {
  Up = 16,
  Down = 64,
  Cross = 16384,
}

function next(phase: Phase): Phase {
  switch (phase) {
    case Phase.Idle:
      return Phase.Running;
    case Phase.Running:
      return Phase.Done;
    case Phase.Done:
      return Phase.Idle;
  }
}

export function case_string_enum(): Phase[] {
  return [Phase.Idle, next(Phase.Idle), next(next(Phase.Idle)), next(Phase.Done)];
}

export function case_string_enum_text(): string {
  const phase: Phase = next(Phase.Running);
  return `phase: ${phase}`;
}

export function case_numeric_enum(): Tile[] {
  return [Tile.Empty, Tile.Wall, Tile.Door];
}

export function case_numeric_switch(): string {
  const glyph = (tile: Tile): string => {
    switch (tile) {
      case Tile.Empty:
        return ".";
      case Tile.Wall:
        return "#";
      case Tile.Door:
        return "+";
    }
  };
  const row: Tile[] = [Tile.Wall, Tile.Empty, Tile.Door, Tile.Wall];
  return row.map((tile) => glyph(tile)).join("");
}

export function case_explicit_values(): Key[] {
  return [Key.Up, Key.Down, Key.Cross];
}

export function case_compare(): boolean[] {
  const tiles: Tile[] = [Tile.Wall, Tile.Door];
  return [tiles[0] === Tile.Wall, tiles[1] === Tile.Wall, tiles.includes(Tile.Door)];
}

export function case_in_object(): { phase: Phase; under: Tile } {
  const actor: { phase: Phase; under: Tile } = { phase: Phase.Idle, under: Tile.Empty };
  actor.phase = Phase.Running;
  actor.under = Tile.Door;
  return actor;
}

export function case_as_number(): i32 {
  const key: i32 = Key.Up;
  return key * 2;
}

export function case_default_clause(): i32[] {
  const cost = (tile: Tile): i32 => {
    switch (tile) {
      case Tile.Wall:
        return 99;
      default:
        return 1;
    }
  };
  return [cost(Tile.Empty), cost(Tile.Wall), cost(Tile.Door)];
}
