// The forms a test can force. Where an analysis chooses a representation from what it proved,
// a wrong proof shows only in the programs it was wrong about. The forced form needs no proof,
// so a program that behaves differently with and without it shows a wrong one.
//
// A stage asks `session.isForced(name)`. A name that no stage asks for has no effect.

interface ForceInfo {
  /** What a compilation with the name does in place of a choice. */
  readonly meaning: string;
  /** The stage that reads the name. */
  readonly stage: string;
}

export const FORCES = {
  "numbers.f64": { meaning: "every `number` without a declared type is a double, and what was proved about its values is checked after each write", stage: "numbers" },
  "state.scope": { meaning: "the variables that the closures of one activation share live in a store, never in an object or a static", stage: "environments" },
  "errors.result": { meaning: "every function that can raise returns a result, also where no handler surrounds a call", stage: "raises" },
  "identity.all": { meaning: "every object, array, collection and function has an id, also where the program compares none", stage: "identity" },
  "dyn.tree": { meaning: "parsed data becomes a tree that is then converted, never the result of a decoder", stage: "codecs" },
  "binary.bytes": { meaning: "the elements of every typed array are stored as bytes", stage: "buffers" },
  "binary.window": { meaning: "a stored view of a buffer owns the buffer, where that is legal, in place of a position in it", stage: "buffers" },
  "regexp.table": { meaning: "every pattern is a table for the matching machine, never a function of its own", stage: "regexp" },
  "solid.links": { meaning: "a cell has a list of observers, also where it has one possible observer with one slot", stage: "lower-reactive" },
  "solid.bindings": { meaning: "a view binding of Solid is a reaction with edges and a place in the queue, never a dirty bit alone", stage: "lower-reactive" },
  "vue.keys": { meaning: "a key is tracked also where nothing writes it", stage: "lower-reactive" },
  "vue.then": { meaning: "the key `then` is tracked also in a program without a sync watcher", stage: "lower-reactive" },
  "vue.pools": { meaning: "every class of reactive content is pooled, also where each object has one home", stage: "pools" },
  "vue.modes": { meaning: "the mode of a reactive or raw name is a bit of its handle, also where it is known", stage: "pools" },
  "vue.links": { meaning: "a subscription is a link, also in a component with one watcher, where a bit would do", stage: "lower-reactive" },
  "vue.bindings": { meaning: "a view binding of Vue is a watcher with links, never a bit in the dirty mask of a record", stage: "lower-reactive" },
} as const satisfies Readonly<Record<string, ForceInfo>>;

export type ForceName = keyof typeof FORCES;
export type ForceSet = ReadonlySet<ForceName>;

/** In the order of the table. */
export function forceNames(): readonly ForceName[] {
  // Object.keys has the type string[], and the table has no other key.
  return Object.keys(FORCES) as ForceName[];
}

export function isForceName(name: string): name is ForceName {
  return Object.hasOwn(FORCES, name);
}

/** The names in the order of the table, as the command lines take them. Equal for equal sets. */
export function forceText(force: ForceSet): string {
  return forceNames().filter((name) => force.has(name)).join(",");
}
