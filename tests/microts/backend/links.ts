// A program over types that hold themselves: each is built, copied, compared, taken apart
// and released, small and nested deep. The stack of the native runner holds no frame for
// each object of the deep values.

interface Family {
  /** The type. Its values nest through `rest`. */
  readonly name: string;
  readonly types: string;
  /** A copy and a comparison have a frame for each object: the next one has no position that the type gives. */
  readonly recurses?: true | undefined;
  /** A function value has no comparison and no text: the copy is taken apart. */
  readonly isOpaque?: true;
  /** Gives `@make`: a value with the number `_0` around `_1: name?`. Locals from `_2` on are free. */
  readonly make: readonly string[];
  /** Moves a text out of `_0: name`, from below a link or a nest. Locals from `_1` on are free. */
  readonly take: readonly string[];
}

const ELEVEN = Array.from({ length: 11 }, () => "i32").join(", ");
const ZEROS = Array.from({ length: 11 }, () => "0i32").join(", ");
const text = (local: number): string => `let _${local}: str = rt text.format("n", &_0) : str`;
/** Binds the value of the option `_1`, and in its absence returns the result of `lines`. */
const given = (local: number, name: string, ...lines: readonly string[]): readonly string[] => [
  "match _1 {",
  `some (_${local}: ${name}) => {`,
  ...lines,
  "}",
  "none => {",
  "}",
  "}",
];

const FAMILIES: readonly Family[] = [
  {
    name: "Chain",
    types: "recursive struct Chain#0 { text: str, boxed optional next: Chain? }",
    make: [text(2), "let _3: Chain = make struct Chain { text = move _2, next = move _1 }", "return move _3"],
    take: ["unwrap some (_1: Chain) = _0.next else trap assert-present", "unwrap some (_2: Chain) = _1.next else trap assert-present", "return move _2.text"],
  },
  {
    // `T?` and `T?null` are one type in Rust.
    name: "Two",
    types: "recursive struct Two#1 { n: i32, text: str, boxed left: Two?, boxed right: Two?null }",
    make: [
      text(2),
      "let _3: Two = make struct Two { n = 0i32, text = \"leaf\", left = none:Two?, right = none:Two?null }",
      "let _4: Two?null = make some Two?null { move _3 }",
      "let _5: Two = make struct Two { n = copy _0, text = move _2, left = move _1, right = move _4 }",
      "return move _5",
    ],
    take: ["unwrap some (_1: Two) = _0.right else trap assert-present", "return move _1.text"],
  },
  {
    name: "List",
    types: `enum Tag_cons { cons = "cons" }
enum Tag_nil { nil = "nil" }
struct Nil { kind: Tag_nil }
recursive struct Cons#3 { kind: Tag_cons, head: str, boxed tail: List }
union List by kind { Cons = "cons": Cons, Nil = "nil": Nil }`,
    make: [
      text(2),
      ...given(3, "List", "let _4: Cons = make struct Cons { kind = Tag_cons::cons, head = move _2, tail = move _3 }", "let _5: List = make union List::Cons { move _4 }", "return move _5"),
      "let _6: Nil = make struct Nil { kind = Tag_nil::nil }",
      "let _7: List = make union List::Nil { move _6 }",
      "return move _7",
    ],
    take: ["unwrap variant Cons (_1: Cons) = _0 else trap assert-variant", "unwrap variant Cons (_2: Cons) = _1.tail else trap assert-variant", "return move _2.head"],
  },
  {
    // The box holds more than one part: one is moved out and the others stay.
    name: "Knot",
    types: "recursive struct Knot#4 { n: i32, boxed pair: (Knot?, str) }",
    make: [
      text(2),
      "let _3: (Knot?, str) = make tuple (Knot?, str) { move _1, move _2 }",
      "let _4: Knot = make struct Knot { n = copy _0, pair = move _3 }",
      "return move _4",
    ],
    take: ["unwrap some (_1: Knot) = _0.pair.0 else trap assert-present", "return move _1.pair.1"],
  },
  {
    name: "Wide",
    types: `recursive struct Wide#5 { n: i32, boxed row: (${ELEVEN}, str, Wide?) }`,
    make: [
      text(2),
      `let _3: (${ELEVEN}, str, Wide?) = make tuple (${ELEVEN}, str, Wide?) { ${ZEROS}, move _2, move _1 }`,
      "let _4: Wide = make struct Wide { n = copy _0, row = move _3 }",
      "return move _4",
    ],
    take: ["return move _0.row.11"],
  },
  {
    name: "Item",
    types: "recursive struct Item#6 { text: str, children: [Item] }",
    recurses: true,
    make: [
      text(2),
      "let mut _3: [Item] = array<Item>[]",
      ...given(4, "Item", "eval rt seq.push(&mut _3, move _4) : unit"),
      "let _6: [Item] = array<Item>[]",
      "let _5: Item = make struct Item { text = \"last\", children = move _6 }",
      "eval rt seq.push(&mut _3, move _5) : unit",
      "let _7: Item = make struct Item { text = move _2, children = move _3 }",
      "return move _7",
    ],
    take: [
      "let mut _1: [Item] = move _0.children",
      "let _2: Item? = rt seq.shift(&mut _1) : Item?",
      "unwrap some (mut _3: Item) = _2 else trap assert-present",
      "let _4: Item? = rt seq.pop(&mut _3.children) : Item?",
      "unwrap some (_5: Item) = _4 else trap assert-present",
      "return move _5.text",
    ],
  },
  {
    name: "Kid",
    types: "newtype Kids = [Kid]\nrecursive struct Kid#7 { text: str, kids: Kids }",
    recurses: true,
    make: [
      text(2),
      "let mut _3: [Kid] = array<Kid>[]",
      ...given(4, "Kid", "eval rt seq.push(&mut _3, move _4) : unit"),
      "let _5: Kids = make newtype Kids { move _3 }",
      "let _6: Kid = make struct Kid { text = move _2, kids = move _5 }",
      "return move _6",
    ],
    take: ["let _1: Kids = move _0.kids", "let _2: i32 = rt seq.length(&_1.inner()) : i32", "let _3: str = rt text.format(&_2) : str", "return move _3"],
  },
  {
    name: "Side",
    types: "recursive struct Side#8 { text: str, boxed sides: [Side?; 2] }",
    recurses: true,
    make: [
      text(2),
      "let _3: [Side?; 2] = make fixed [Side?; 2] { none:Side?, move _1 }",
      "let _4: Side = make struct Side { text = move _2, sides = move _3 }",
      "return move _4",
    ],
    take: ["unwrap some (_1: &Side) = _0.sides[1i32] else trap assert-present", "unwrap some (_2: &Side) = _1.sides[1i32] else trap assert-present", "let _3: str = rt text.format(&_2.text) : str", "return move _3"],
  },
  {
    name: "Few",
    types: "recursive struct Few#9 { text: str, boxed few: cap<[Few], 2> }",
    recurses: true,
    make: [
      text(2),
      "let mut _3: cap<[Few], 2> = rt val.default() : cap<[Few], 2>",
      ...given(4, "Few", "eval rt seq.push(&mut _3, move _4) : unit"),
      "let _5: Few = make struct Few { text = move _2, few = move _3 }",
      "return move _5",
    ],
    take: ["return move _0.text"],
  },
  {
    name: "Term",
    types: "sum Term closure-set { zero, leaf { text: str }, neg { text: str, boxed of: Term } }",
    recurses: true,
    isOpaque: true,
    make: [
      text(2),
      ...given(3, "Term", "let _4: Term = make sum Term::neg { text = move _2, of = move _3 }", "return move _4"),
      "let _5: Term = make sum Term::leaf { text = move _2 }",
      "return move _5",
    ],
    take: [
      "unwrap variant neg (of = _1: Term) = _0 else trap assert-variant",
      "unwrap variant neg (text = _2: str, of = _3: Term) = _1 else trap assert-variant",
      "return move _2",
    ],
  },
];

/** The depth of the small values, the depth at which a frame for each object does not fit, and one at which it does. */
const SMALL = 3;
const DEEP = 3000;
const FITTING = 30;

function program({ name, types, recurses, isOpaque, make, take }: Family): { readonly types: string; readonly exports: readonly string[]; readonly fns: string } {
  const id = name.toLowerCase();
  const result = `(bool, bool, ${name})`;
  const deep = recurses ? FITTING : DEEP;
  const shown = `fn @case_${id}_small() -> ${result} role=function {
  let _0:a: ${name} = call @${id}.build(${SMALL}i32)
  let _1:b: ${name} = call @${id}.copy(&_0)
  let _2:c: ${name} = call @${id}.build(${SMALL + 1}i32)
  let _3: bool = rt val.equals(&_0, &_1) : bool
  let _4: bool = rt val.equals(&_0, &_2) : bool
  let _5: ${result} = make tuple ${result} { copy _3, copy _4, move _1 }
  return move _5
}
fn @case_${id}_deep() -> bool role=function {
  let _0:a: ${name} = call @${id}.build(${deep}i32)
  let _1:b: ${name} = call @${id}.copy(&_0)
  let _2: bool = rt val.equals(&_0, &_1) : bool
  return copy _2
}
`;
  const opaque = [["small", SMALL], ["deep", deep]].map(([part, depth]) => `fn @case_${id}_${part}() -> str role=function {
  let _0:a: ${name} = call @${id}.build(${depth}i32)
  let _1:b: ${name} = call @${id}.copy(&_0)
  let _2: str = call @${id}.take(move _1)
  return move _2
}
`).join("");
  return {
    types,
    exports: ["small", "deep", "taken"].map((each) => `case_${id}_${each}`),
    fns: `fn @${id}.make(_0:n: i32, _1:rest: ${name}?) -> ${name} role=function {
${make.join("\n")}
}
fn @${id}.build(_0:depth: i32) -> ${name} role=function labels=1 {
  let mut _1:n: i32 = 1i32
  let mut _2:all: ${name} = call @${id}.make(0i32, none:${name}?)
  loop 'l0 {
    let _3: bool = gt copy _1, copy _0
    if copy _3 {
      break 'l0
    }
    let _4: ${name}? = make some ${name}? { move _2 }
    _2 = call @${id}.make(copy _1, move _4)
    _1 = add copy _1, 1i32
  }
  return move _2
}
fn @${id}.copy(_0:value: &${name}) -> ${name} role=function {
  let _1: ${name} = clone[borrowed-source](&_0)
  return move _1
}
${isOpaque ? opaque : shown}fn @${id}.take(_0:value: ${name}) -> str role=function {
${take.join("\n")}
}
fn @case_${id}_taken() -> str role=function {
  let _0:a: ${name} = call @${id}.build(${DEEP}i32)
  let _1: str = call @${id}.take(move _0)
  return move _1
}
`,
  };
}

/** Copies of values whose copy recurses, nested deeper than the stack of the runner holds. */
export function deepCopiesProgram(): string {
  return link(FAMILIES.map((family) => {
    const parts = program({ ...family, recurses: undefined });
    return { ...parts, exports: parts.exports.filter((name) => family.recurses && name.endsWith("_deep")) };
  }));
}

export function linksProgram(): string {
  return link(FAMILIES.map(program));
}

function link(all: readonly ReturnType<typeof program>[]): string {
  return [
    "mir phase=owned dialect=solid",
    ...all.map(({ types }) => types),
    ...all.flatMap(({ exports }) => exports.map((name) => `export fn ${name} = @${name}`)),
    "entry init=@init",
    "fn @init() -> unit role=entry {}",
    ...all.map(({ fns }) => fns),
  ].join("\n");
}
