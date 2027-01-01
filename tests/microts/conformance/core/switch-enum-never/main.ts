// A `switch` over every member of an enum whose default branch has the type `never`.
import type { i32 } from "@pocketjs/framework/solid/std";

enum Light {
  Red = "red",
  Amber = "amber",
  Green = "green",
}

enum Gear {
  Reverse = -1,
  Neutral,
  First,
}

type Size = "s" | "m" | "l";

export function case_string_enum(): Light[] {
  const next = (light: Light): Light => {
    switch (light) {
      case Light.Red:
        return Light.Green;
      case Light.Green:
        return Light.Amber;
      case Light.Amber:
        return Light.Red;
      default: {
        const unhandled: never = light;
        return unhandled;
      }
    }
  };
  return [next(Light.Red), next(Light.Amber), next(Light.Green)];
}

export function case_numeric_enum(): i32[] {
  const speed = (gear: Gear): i32 => {
    switch (gear) {
      case Gear.Reverse:
        return -5;
      case Gear.Neutral:
        return 0;
      case Gear.First:
        return 20;
      default: {
        const unhandled: never = gear;
        return unhandled;
      }
    }
  };
  return [speed(Gear.Reverse), speed(Gear.Neutral), speed(Gear.First)];
}

export function case_literals(): i32[] {
  const width = (size: Size): i32 => {
    switch (size) {
      case "s":
        return 10;
      case "m":
      case "l":
        return 20;
      default: {
        const unhandled: never = size;
        throw new Error(`unknown size ${unhandled}`);
      }
    }
  };
  return [width("s"), width("m"), width("l")];
}

export function case_assigned_in_each_clause(): string {
  const lights: Light[] = [Light.Green, Light.Red];
  let text = "";
  for (const light of lights) {
    let letter: string;
    switch (light) {
      case Light.Red:
        letter = "R";
        break;
      case Light.Amber:
        letter = "A";
        break;
      case Light.Green:
        letter = "G";
        break;
    }
    text += letter;
  }
  return text;
}
