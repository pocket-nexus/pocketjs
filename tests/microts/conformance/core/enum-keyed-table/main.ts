// A record with one property per member of an enum, indexed by a value of the enum.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

enum Kind {
  Sword = "sword",
  Potion = "potion",
  Key = "key",
}

const names: Record<Kind, string> = { [Kind.Sword]: "Iron sword", [Kind.Potion]: "Red potion", [Kind.Key]: "Old key" };
const order: Kind[] = [Kind.Key, Kind.Sword, Kind.Potion];

export const counts: Record<Kind, i32> = { sword: 0, potion: 0, key: 0 };
export const probes = ["counts"];

export function case_read(): string[] {
  return order.map((kind) => names[kind]);
}

export function case_write(): void {
  for (const kind of order) counts[kind] = names[kind].length;
}

export function case_compound_write(): void {
  const found: Kind[] = [Kind.Key, Kind.Key, Kind.Potion];
  for (const kind of found) counts[kind] += 10;
  counts[order[0]!]++;
}

export function case_constant_member(): i32 {
  counts[Kind.Sword] -= 1;
  return counts[Kind.Sword] + counts.key;
}

enum Tile {
  Floor,
  Wall,
  Water,
}

const costs: Record<Tile, f64> = { [Tile.Floor]: 1, [Tile.Wall]: 99, [Tile.Water]: 2.5 };

export function case_numeric_enum_read(): f64 {
  const path: Tile[] = [Tile.Floor, Tile.Water, Tile.Water];
  let cost: f64 = 0;
  for (const tile of path) cost += costs[tile];
  return cost;
}

export function case_numeric_enum_write(): i32[] {
  const seen: Record<Tile, i32> = { [Tile.Floor]: 0, [Tile.Wall]: 0, [Tile.Water]: 0 };
  const map: Tile[] = [Tile.Wall, Tile.Floor, Tile.Wall];
  for (const tile of map) seen[tile] += 1;
  return [seen[Tile.Floor], seen[Tile.Wall], seen[Tile.Water]];
}

type Side = "left" | "right";

export function case_objects_in_the_table(): Record<Side, { hits: i32; log: string[] }> {
  const table: Record<Side, { hits: i32; log: string[] }> = { left: { hits: 0, log: [] }, right: { hits: 0, log: [] } };
  const rounds: Side[] = ["left", "right", "left"];
  for (const side of rounds) {
    table[side].hits += 1;
    table[side].log.push(`${side} ${table[side].hits}`);
  }
  return table;
}

export function case_functions_in_the_table(): i32[] {
  const apply: Record<Side, (n: i32) => i32> = { left: (n) => n << 1, right: (n) => n >> 1 };
  const sides: Side[] = ["left", "right"];
  return sides.map((side) => apply[side](6));
}

export function case_optional_values(): string[] {
  const shortcuts: Partial<Record<Kind, string>> = { key: "K" };
  shortcuts[Kind.Sword] = "S";
  return order.map((kind) => shortcuts[kind] ?? "-");
}
