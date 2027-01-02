import type { i32 } from "@pocketjs/framework/solid/std";

type Direction = "north" | "east" | "south" | "west";
type Level = 1 | 2 | 3;

const all: readonly Direction[] = ["north", "east", "south", "west"];

function opposite(direction: Direction): Direction {
  switch (direction) {
    case "north":
      return "south";
    case "south":
      return "north";
    case "east":
      return "west";
    case "west":
      return "east";
  }
}

export function case_exhaustive_switch(): Direction[] {
  return all.map(opposite);
}

export function case_compare(): boolean[] {
  const heading: Direction = all[1]!;
  return [heading === "east", heading === "west", heading !== "north"];
}

export function case_turn(): Direction {
  let heading: Direction = "north";
  for (let i: i32 = 0; i < 6; i++) {
    const at: i32 = all.indexOf(heading);
    heading = all[(at + 1) % all.length]!;
  }
  return heading;
}

export function case_as_text(): string {
  const heading: Direction = opposite("west");
  const text: string = heading;
  return `${text.toUpperCase()} ${text.length} ${heading}`;
}

export function case_in_object(): { at: Direction; seen: Direction[] } {
  return { at: "south", seen: ["north", "east"] };
}

export function case_conditional_value(): Direction[] {
  const step = (dx: i32): Direction => (dx > 0 ? "east" : "west");
  return [step(1), step(-1)];
}

export function case_subset(): string[] {
  const vertical = (direction: Direction): string => {
    if (direction === "north" || direction === "south") return `vertical ${direction}`;
    return `horizontal ${direction}`;
  };
  return all.map(vertical);
}

export function case_switch_with_default(): i32[] {
  const score = (direction: Direction): i32 => {
    switch (direction) {
      case "north":
        return 10;
      default:
        return 1;
    }
  };
  return all.map((direction) => score(direction));
}

export function case_number_literals(): string[] {
  const name = (level: Level): string => {
    switch (level) {
      case 1:
        return "easy";
      case 2:
        return "normal";
      case 3:
        return "hard";
    }
  };
  const levels: Level[] = [3, 1, 2];
  return levels.map((level) => name(level));
}

export function case_number_literal_value(): string {
  const level: Level = 2;
  const levels: Level[] = [1, level];
  return `${levels.join("/")} ${level === levels[1]}`;
}
