// The arguments of the test commands that force the forms of driver/force.ts:
//
//   --force a,b                     one set of names; each further --force is one more set
//   --force-random <seed> <count>   sets drawn from the table of names
//
// Each program is then compiled with the choices of the compiler and once for each set.

import { type ForceName, forceNames, type ForceSet, forceText, isForceName } from "../driver/force.ts";
import { Choices } from "./fuzz/choices.ts";

export const FORCE_USAGE = `  --force <names>                 compile each program again with these forms forced, a list separated
                                  by commas; more than one --force gives more than one set
  --force-random <seed> <count>   the same with sets drawn from all names
  names: ${forceNames().join(", ")}
`;

/** A mistake in these arguments. The message says what is expected. */
export class ForceArgsError extends Error {
  override readonly name = "ForceArgsError";
}

export interface ForceArgs {
  /** Different sets with at least one name each, in the order they were given. */
  readonly sets: readonly ForceSet[];
  /** The other arguments. */
  readonly rest: readonly string[];
}

/** Takes the two options out of the arguments of a command. */
export function takeForceArgs(args: readonly string[]): ForceArgs {
  const sets: ForceSet[] = [];
  const rest: string[] = [];
  for (let i = 0; i < args.length; ) {
    const arg = args[i++] ?? "";
    if (arg === "--force") sets.push(parseForceSet(args[i++] ?? ""));
    else if (arg.startsWith("--force=")) sets.push(parseForceSet(arg.slice("--force=".length)));
    else if (arg === "--force-random") {
      const seed = count("the seed", args[i++], 0);
      sets.push(...randomForceSets(seed, count("the count", args[i++], 1)));
    } else rest.push(arg);
  }
  return { sets: [...new Map(sets.map((set) => [forceText(set), set])).values()], rest };
}

/** Throws ForceArgsError for a name that is not in the table. */
export function parseForceSet(text: string): ForceSet {
  const names = text.split(",").map((name) => name.trim()).filter((name) => name !== "");
  if (names.length === 0) throw new ForceArgsError(`--force takes at least one of ${forceNames().join(", ")}`);
  return new Set(names.map((name): ForceName => {
    if (!isForceName(name)) throw new ForceArgsError(`--force has the unknown name "${name}"; the names are ${forceNames().join(", ")}`);
    return name;
  }));
}

/**
 * Different sets that are not empty. Each size from one name to all names is equally likely: a
 * set of one name shows its effect alone, and large sets show how the forms work together.
 */
export function randomForceSets(seed: number, wanted: number): readonly ForceSet[] {
  const names = forceNames();
  if (wanted > 2 ** names.length - 1) throw new ForceArgsError(`--force-random: there are fewer than ${wanted} sets of ${names.length} names`);
  const choices = new Choices(seed);
  const sets = new Map<string, ForceSet>();
  while (sets.size < wanted) {
    const left = [...names];
    const set = new Set(Array.from({ length: choices.between(1, names.length) }, () => left.splice(choices.below(left.length), 1)).flat());
    sets.set(forceText(set), set);
  }
  return [...sets.values()];
}

function count(what: string, text: string | undefined, least: number): number {
  const value = Number(text);
  if (text === undefined || text === "" || !Number.isSafeInteger(value) || value < least) {
    throw new ForceArgsError(`--force-random takes a seed and a count, and ${what} is ${text === undefined ? "missing" : `"${text}"`}`);
  }
  return value;
}
