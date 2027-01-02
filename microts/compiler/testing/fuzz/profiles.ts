// The weights of the grammar. A weight is relative to the others of its table; a percentage
// says so in its name. A profile changes the weights and never the grammar.

/** The productions of a statement. */
export type StmtKind =
  | "declare" // const a = …
  | "writeScalar" // place.n = …
  | "store" // place.p = object, array[i] = object, variable = object
  | "swap" // two slots exchange their objects
  | "spread" // one object in several elements, by a loop
  | "arrayOp" // push, pop, splice, sort, …
  | "call" // a function of the module or a method, for its effect
  | "callValue" // a function value
  | "if"
  | "ifPresent" // a narrowed optional place or local
  | "ifMember" // a narrowed union
  | "switch"
  | "forOf"
  | "forIndex"
  | "while" // takes elements until the array is empty
  | "forEach"
  | "closure" // const f = (…) => …
  | "destructure"
  | "fill" // place.o ??= object
  | "log"
  | "block"
  | "exit" // break, continue or an early return
  | "recurse"
  | "position" // let i = …, i++
  | "bounded" // a text or an array with a capacity
  | "order" // place += call that writes the place, [place, call, place]
  | "state"; // let c = …; const f = () => { c = …; }

/** Where a value of an aggregate type comes from. */
export type ValueKind =
  | "fresh" // a literal, a constructor, a factory
  | "place" // a second name
  | "call"
  | "choose" // c ? a : b, a ?? b
  | "derive"; // filter, spread, find, pop, …

export interface Profile {
  readonly name: string;
  readonly stmts: Readonly<Record<StmtKind, number>>;
  readonly values: Readonly<Record<ValueKind, number>>;
  /** How often a program declares each of these. */
  readonly classPercent: number;
  readonly unionPercent: number;
  readonly recursivePercent: number;
  /** A record with function-typed fields. */
  readonly handlerPercent: number;
  readonly functions: readonly [least: number, most: number];
  readonly caseStmts: readonly [least: number, most: number];
  /** A local is not named again after its whole value was stored, passed or returned. */
  readonly consumePercent: number;
  /** A place starts at the result of a call. */
  readonly callRootPercent: number;
  /** A second argument of a type is the place of the first. */
  readonly sameArgumentPercent: number;
  /** An index is something else than a literal: a variable, a variable and a constant, a distance to the end. */
  readonly positionPercent: number;
  /** An expression without parts is a call of the library: of `Math`, or a method of a text or of an array. */
  readonly libraryPercent: number;
  /** An operand reads what another one writes. */
  readonly orderPercent: number;
  /** Functions that write a place of the module and give a number. */
  readonly effects: readonly [least: number, most: number];
  /** A program has functions that give functions with a state of their own. */
  readonly statePercent: number;
  readonly genericPercent: number;
  /** An optional type has `null`. */
  readonly nullPercent: number;
  /** A program has floats, texts and arrays of them. */
  readonly scalarPercent: number;
  /** Few and small types, so that two places of a program often have the same one. */
  readonly isSmall: boolean;
}

const BALANCED: Profile = {
  name: "balanced",
  stmts: {
    declare: 14, writeScalar: 16, store: 9, swap: 3, spread: 1, arrayOp: 10, call: 12, callValue: 2, if: 5, ifPresent: 6, ifMember: 4, switch: 1,
    forOf: 6, forIndex: 3, while: 1, forEach: 3, closure: 3, destructure: 3, fill: 2, log: 2, block: 2, exit: 2, recurse: 2, position: 1, bounded: 1, order: 2, state: 2,
  },
  values: { fresh: 30, place: 34, call: 14, choose: 5, derive: 12 },
  classPercent: 60,
  unionPercent: 45,
  recursivePercent: 15,
  handlerPercent: 20,
  functions: [1, 4],
  caseStmts: [3, 8],
  consumePercent: 75,
  callRootPercent: 12,
  sameArgumentPercent: 15,
  positionPercent: 30,
  libraryPercent: 8,
  orderPercent: 5,
  effects: [0, 2],
  statePercent: 15,
  genericPercent: 25,
  nullPercent: 20,
  scalarPercent: 25,
  isSmall: false,
};

const CALLS: Profile = {
  ...BALANCED,
  name: "calls",
  stmts: { ...BALANCED.stmts, call: 30, recurse: 6, arrayOp: 6, forOf: 4, closure: 1 },
  values: { fresh: 24, place: 34, call: 32, choose: 5, derive: 6 },
  classPercent: 80,
  functions: [3, 7],
  caseStmts: [3, 7],
  callRootPercent: 30,
  sameArgumentPercent: 25,
};

const CLOSURES: Profile = {
  ...BALANCED,
  name: "closures",
  stmts: { ...BALANCED.stmts, closure: 12, callValue: 18, forEach: 8, arrayOp: 7, call: 9, state: 14, order: 4 },
  handlerPercent: 60,
  statePercent: 80,
  functions: [1, 4],
  caseStmts: [4, 8],
};

const ARRAYS: Profile = {
  ...BALANCED,
  name: "arrays",
  stmts: { ...BALANCED.stmts, arrayOp: 26, swap: 9, spread: 2, forOf: 10, forIndex: 7, while: 3, forEach: 6, store: 13, position: 3 },
  values: { fresh: 26, place: 34, call: 10, choose: 4, derive: 26 },
  classPercent: 35,
  unionPercent: 30,
  functions: [1, 3],
  caseStmts: [4, 9],
};

/** Short programs over a few slots of one object type, with every kind of position. */
const SLOTS: Profile = {
  ...BALANCED,
  name: "slots",
  stmts: {
    declare: 14, writeScalar: 20, store: 20, swap: 8, spread: 4, arrayOp: 22, call: 10, callValue: 3, if: 3, ifPresent: 5, ifMember: 0, switch: 0,
    forOf: 4, forIndex: 5, while: 1, forEach: 2, closure: 4, destructure: 1, fill: 3, log: 0, block: 1, exit: 1, recurse: 0, position: 9, bounded: 0, order: 2, state: 2,
  },
  values: { fresh: 22, place: 54, call: 10, choose: 3, derive: 12 },
  classPercent: 0,
  unionPercent: 0,
  recursivePercent: 0,
  handlerPercent: 20,
  functions: [0, 2],
  caseStmts: [3, 7],
  consumePercent: 45,
  callRootPercent: 10,
  positionPercent: 60,
  libraryPercent: 4,
  scalarPercent: 0,
  isSmall: true,
};

/** Numbers, texts and arrays of them, in expressions whose operands write what others read. */
const SCALARS: Profile = {
  ...BALANCED,
  name: "scalars",
  stmts: { ...BALANCED.stmts, declare: 22, writeScalar: 24, store: 4, swap: 1, arrayOp: 6, call: 8, order: 20, state: 5, log: 5, position: 4, bounded: 3 },
  classPercent: 25,
  unionPercent: 10,
  recursivePercent: 0,
  handlerPercent: 0,
  functions: [1, 3],
  caseStmts: [4, 9],
  libraryPercent: 45,
  orderPercent: 22,
  effects: [1, 3],
  scalarPercent: 100,
};

/** Generic functions and interfaces at several types. */
const GENERICS: Profile = {
  ...BALANCED,
  name: "generics",
  stmts: { ...BALANCED.stmts, call: 24 },
  values: { fresh: 24, place: 32, call: 28, choose: 6, derive: 10 },
  classPercent: 30,
  unionPercent: 20,
  handlerPercent: 10,
  functions: [1, 2],
  libraryPercent: 14,
  genericPercent: 100,
  scalarPercent: 50,
};

export const PROFILES: readonly Profile[] = [BALANCED, CALLS, CLOSURES, ARRAYS, SLOTS, SCALARS, GENERICS];

export function profileNamed(name: string): Profile | undefined {
  return PROFILES.find((profile) => profile.name === name);
}
