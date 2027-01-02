// What a runner saw while it ran a conformance case, and its text form.
//
// One observation is one line. Fields are separated by one space; names contain no space,
// and every text is escaped so that it contains no line break.
//
//   result <fn> <canonical value>
//   probe <fn> <name> <canonical value>
//   log <fn> <JSON string>
//   trap <fn> <JSON string>

import { unreachable } from "../support/assert.ts";

/** Stands for the case function in observations made while the modules initialise. */
export const INIT = "init";

export type Observation =
  /** The canonical text of the value a case function returned. */
  | { readonly kind: "result"; readonly fn: string; readonly text: string }
  /** The canonical text of an exported variable, read after the function returned. */
  | { readonly kind: "probe"; readonly fn: string; readonly name: string; readonly text: string }
  /** The text of one host log command, unescaped. */
  | { readonly kind: "log"; readonly fn: string; readonly text: string }
  /** The function threw or panicked. */
  | { readonly kind: "trap"; readonly fn: string; readonly message: string };

export function formatObservation(o: Observation): string {
  switch (o.kind) {
    case "result":
      return `result ${o.fn} ${o.text}`;
    case "probe":
      return `probe ${o.fn} ${o.name} ${o.text}`;
    case "log":
      return `log ${o.fn} ${JSON.stringify(o.text)}`;
    case "trap":
      return `trap ${o.fn} ${JSON.stringify(o.message)}`;
    default:
      return unreachable(o, "observation");
  }
}

/**
 * The line two runners are compared by. The message of a trap is left out: a JavaScript
 * exception and a Rust panic word the same fault differently.
 */
export function comparableText(o: Observation): string {
  return o.kind === "trap" ? `trap ${o.fn}` : formatObservation(o);
}

/** The inverse of `formatObservation`; undefined for a line that is not an observation. */
export function parseObservation(line: string): Observation | undefined {
  const [kind, afterKind] = splitWord(line);
  const [fn, rest] = splitWord(afterKind);
  if (fn === "" || rest === "") return undefined;
  switch (kind) {
    case "result":
      return { kind, fn, text: rest };
    case "probe": {
      const [name, text] = splitWord(rest);
      return name === "" || text === "" ? undefined : { kind, fn, name, text };
    }
    case "log": {
      const text = parseJsonString(rest);
      return text === undefined ? undefined : { kind, fn, text };
    }
    case "trap": {
      const message = parseJsonString(rest);
      return message === undefined ? undefined : { kind, fn, message };
    }
    default:
      return undefined;
  }
}

function splitWord(text: string): readonly [string, string] {
  const space = text.indexOf(" ");
  return space < 0 ? [text, ""] : [text.slice(0, space), text.slice(space + 1)];
}

function parseJsonString(text: string): string | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}
