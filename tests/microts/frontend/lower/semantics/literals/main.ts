// Lists written with `as const`, and names that are constants.
import type { i32 } from "@pocketjs/framework/solid/std";

const MODES = ["slow", "fast", "off"] as const;
type Mode = (typeof MODES)[number];
const SIZES = [1, 2, 4] as const;
const FLAGS = [true, false] as const;
const MIXED = ["a", 1] as const;

function next(mode: Mode): Mode {
  return MODES[(MODES.indexOf(mode) + 1) % MODES.length] ?? "slow";
}

export function case_list_of_strings(): string {
  let mode: Mode = "slow";
  let out = "";
  for (let i = 0; i < 4; i++) {
    out += mode;
    mode = next(mode);
  }
  for (const each of MODES) out += each.length;
  const first: "slow" = MODES[0];
  const [, second] = MODES;
  return `${out} ${first}${second} ${MODES.includes("off")} ${[...MODES, "slow"].join()}`;
}

export function case_lists_of_numbers_and_booleans(): string {
  let sum: i32 = 0;
  for (const size of SIZES) sum += size;
  let text = "";
  for (const flag of FLAGS) text += flag ? "y" : "n";
  return `${sum} ${SIZES[2]} ${text} ${MIXED[0]}${MIXED[1]}`;
}

export function case_character_of_a_literal(): string {
  return MODES.map((mode) => mode[0] ?? "").join("");
}

export function case_constant_property_names(): string {
  const key = "x";
  const point = { [key]: 1, y: 2 };
  const { [key]: x, ["y"]: y } = point;
  let z = 0;
  ({ [key]: z } = { [key]: 5 });
  return `${x}${y}${z}`;
}
