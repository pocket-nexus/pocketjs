// Rust syntax tree: the subset of Rust the backend emits.
//
// The tree holds no parentheses and no layout; the printer derives both. Identifiers are
// stored in their Rust spelling (`r#type` for a keyword, see names.ts). Absent parts are
// `null`, so that a constructor cannot forget one. `dyn` types and `static mut` have no
// node: generated programs do not contain them.
//
// The texts of the program have nodes of their own (`TextExpr`, `RefExpr.gives` and the
// pattern "text"), which say what is meant. text-forms.ts alone makes them, and gives them
// their Rust when the tree is printed.

// ---------------------------------------------------------------- paths and generics

export interface Path {
  /** `<T>::…` or `<T as Trait>::…`. */
  readonly qself: QSelf | null;
  /** Starts with `::`. */
  readonly global: boolean;
  readonly segments: readonly PathSegment[];
}

export interface QSelf {
  readonly ty: Type;
  readonly trait: Path | null;
}

export interface PathSegment {
  readonly name: string;
  readonly args: GenericArgs | null;
}

export type GenericArgs =
  | { readonly kind: "angle"; readonly args: readonly GenericArg[] }
  /** `Fn(A, B) -> C`. */
  | { readonly kind: "paren"; readonly params: readonly Type[]; readonly ret: Type | null };

export type GenericArg =
  | { readonly kind: "type"; readonly ty: Type }
  /** Lifetime and label names are stored without the apostrophe. */
  | { readonly kind: "lifetime"; readonly name: string }
  | { readonly kind: "const"; readonly value: Expr }
  /** `Item = T`. */
  | { readonly kind: "assoc"; readonly name: string; readonly ty: Type };

export interface Generics {
  readonly params: readonly GenericParam[];
  readonly where: readonly WherePredicate[];
}

export type GenericParam =
  | { readonly kind: "lifetime"; readonly name: string; readonly bounds: readonly string[] }
  | {
      readonly kind: "type";
      readonly name: string;
      readonly bounds: readonly Bound[];
      readonly fallback: Type | null;
    }
  | {
      readonly kind: "const";
      readonly name: string;
      readonly ty: Type;
      readonly fallback: Expr | null;
    };

export type Bound =
  /** `maybe` prints `?Trait`. */
  | { readonly kind: "trait"; readonly path: Path; readonly maybe: boolean }
  | { readonly kind: "lifetime"; readonly name: string };

export type WherePredicate =
  | { readonly kind: "type"; readonly ty: Type; readonly bounds: readonly Bound[] }
  | { readonly kind: "lifetime"; readonly name: string; readonly bounds: readonly string[] };

// ---------------------------------------------------------------- types

export type Type =
  | { readonly kind: "path"; readonly path: Path }
  | {
      readonly kind: "ref";
      readonly mutable: boolean;
      readonly lifetime: string | null;
      readonly inner: Type;
    }
  | { readonly kind: "tuple"; readonly elems: readonly Type[] }
  | { readonly kind: "array"; readonly elem: Type; readonly len: Expr }
  | { readonly kind: "slice"; readonly elem: Type }
  | { readonly kind: "unit" }
  | { readonly kind: "never" }
  | { readonly kind: "impl"; readonly bounds: readonly Bound[] }
  | { readonly kind: "fnPtr"; readonly params: readonly Type[]; readonly ret: Type | null }
  | { readonly kind: "infer" };

// ---------------------------------------------------------------- literals

export type IntSuffix =
  | "i8" | "i16" | "i32" | "i64" | "i128" | "isize"
  | "u8" | "u16" | "u32" | "u64" | "u128" | "usize";
export type FloatSuffix = "f32" | "f64";

export type Lit =
  /** Never negative: `-1` is a `unary` node around `1`, as in Rust's grammar. */
  | { readonly kind: "int"; readonly value: bigint; readonly suffix: IntSuffix | null }
  /** Finite and never negative (nor -0). Infinities and NaN are paths (`f64::NAN`). */
  | { readonly kind: "float"; readonly value: number; readonly suffix: FloatSuffix | null }
  | { readonly kind: "bool"; readonly value: boolean }
  /** One Unicode scalar value. */
  | { readonly kind: "char"; readonly value: string }
  /** Well-formed UTF-16: a Rust `str` cannot hold a lone surrogate. */
  | { readonly kind: "str"; readonly value: string }
  | { readonly kind: "byteStr"; readonly bytes: Uint8Array };

// ---------------------------------------------------------------- expressions

export type UnaryOp = "-" | "!" | "*";
export type BinaryOp =
  | "*" | "/" | "%"
  | "+" | "-"
  | "<<" | ">>"
  | "&" | "^" | "|"
  | "==" | "!=" | "<" | ">" | "<=" | ">="
  | "&&" | "||";
export type AssignOp =
  | "=" | "+=" | "-=" | "*=" | "/=" | "%=" | "&=" | "|=" | "^=" | "<<=" | ">>=";

/**
 * The positions a text of the program can stand in.
 * - "owned": a value of the type `Text`.
 * - "lent": a value of the type `Str`.
 * - "given": a reference to a value of any type, which the operand of a generic function is.
 * - "host": what the host and the message of a stop take.
 * - "harness": a `&'static str` of Rust, which the writers of the test harness take.
 */
export type TextPosition = "owned" | "lent" | "given" | "host" | "harness";

/** A text the program contains. `text` has the units the runtime crate can store. */
export interface TextExpr {
  readonly kind: "text";
  readonly text: string;
  readonly as: TextPosition;
}

/**
 * A reference, as the operator of Rust or to a text:
 * - "value": `&expr`, whatever the type of `expr` is.
 * - "text": `expr` is a place of the type `Text`, and the value is a `Str`.
 * - "capped": the same for a place of the type `Cap`.
 * - "str": `expr` has the type `Str`, and the value is a reference to it in the position "given".
 */
export interface RefExpr {
  readonly kind: "ref";
  readonly mutable: boolean;
  readonly expr: Expr;
  readonly gives: "value" | "text" | "capped" | "str";
}

export interface LitExpr {
  readonly kind: "lit";
  readonly lit: Lit;
}
export interface PathExpr {
  readonly kind: "path";
  readonly path: Path;
}
export interface UnaryExpr<E extends Expr = Expr> {
  readonly kind: "unary";
  readonly op: UnaryOp;
  readonly expr: E;
}

/** `{ stmts… tail }`. The label belongs to a block used as an expression. */
export interface Block {
  readonly kind: "block";
  readonly label: string | null;
  readonly stmts: readonly Stmt[];
  readonly tail: Expr | null;
}

/** `let pat = expr` in the condition of an `if` or `while`. */
export interface LetCond {
  readonly kind: "letCond";
  readonly pat: Pattern;
  readonly expr: Expr;
}
export type Cond = Expr | LetCond;

export interface IfExpr {
  readonly kind: "if";
  readonly cond: Cond;
  readonly then: Block;
  readonly orElse: Block | IfExpr | null;
}

export interface FieldInit {
  readonly name: string;
  readonly value: Expr;
}

export interface MatchArm {
  readonly pat: Pattern;
  readonly guard: Expr | null;
  readonly body: Expr;
}

export interface ClosureParam {
  readonly pat: Pattern;
  readonly ty: Type | null;
}

export type MacroDelimiter = "paren" | "bracket" | "brace";

export type MacroBody =
  | { readonly kind: "args"; readonly args: readonly MacroArg[] }
  /** `value; len`, as in `vec![0; n]`. */
  | { readonly kind: "repeat"; readonly value: Expr; readonly len: Expr };

export type MacroArg =
  | { readonly kind: "expr"; readonly expr: Expr }
  | { readonly kind: "type"; readonly ty: Type }
  | { readonly kind: "pat"; readonly pat: Pattern; readonly guard: Expr | null };

export interface MacroCall {
  readonly kind: "macro";
  readonly path: Path;
  readonly delimiter: MacroDelimiter;
  readonly body: MacroBody;
}

export type Expr =
  | LitExpr
  | TextExpr
  | PathExpr
  | UnaryExpr
  | { readonly kind: "binary"; readonly op: BinaryOp; readonly left: Expr; readonly right: Expr }
  | { readonly kind: "assign"; readonly op: AssignOp; readonly place: Expr; readonly value: Expr }
  | RefExpr
  | { readonly kind: "cast"; readonly expr: Expr; readonly ty: Type }
  | { readonly kind: "field"; readonly object: Expr; readonly name: string }
  | { readonly kind: "tupleField"; readonly object: Expr; readonly index: number }
  | { readonly kind: "index"; readonly object: Expr; readonly index: Expr }
  | { readonly kind: "call"; readonly callee: Expr; readonly args: readonly Expr[] }
  | {
      readonly kind: "methodCall";
      readonly receiver: Expr;
      readonly name: string;
      readonly typeArgs: readonly GenericArg[];
      readonly args: readonly Expr[];
    }
  | { readonly kind: "try"; readonly expr: Expr }
  | MacroCall
  | {
      readonly kind: "struct";
      readonly path: Path;
      readonly fields: readonly FieldInit[];
      readonly base: Expr | null;
    }
  | { readonly kind: "tuple"; readonly elems: readonly Expr[] }
  | { readonly kind: "array"; readonly elems: readonly Expr[] }
  | { readonly kind: "repeat"; readonly value: Expr; readonly len: Expr }
  | {
      readonly kind: "range";
      readonly lo: Expr | null;
      readonly hi: Expr | null;
      readonly inclusive: boolean;
    }
  | Block
  | { readonly kind: "unsafe"; readonly block: Block }
  | IfExpr
  | { readonly kind: "match"; readonly scrutinee: Expr; readonly arms: readonly MatchArm[] }
  | { readonly kind: "loop"; readonly label: string | null; readonly body: Block }
  | {
      readonly kind: "while";
      readonly label: string | null;
      readonly cond: Cond;
      readonly body: Block;
    }
  | {
      readonly kind: "for";
      readonly label: string | null;
      readonly pat: Pattern;
      readonly iter: Expr;
      readonly body: Block;
    }
  | { readonly kind: "break"; readonly label: string | null; readonly value: Expr | null }
  | { readonly kind: "continue"; readonly label: string | null }
  | { readonly kind: "return"; readonly value: Expr | null }
  | {
      readonly kind: "closure";
      readonly move: boolean;
      readonly params: readonly ClosureParam[];
      /** When given, `body` is a block: Rust requires one after a return type. */
      readonly ret: Type | null;
      readonly body: Expr;
    };

// ---------------------------------------------------------------- patterns

/** The constants Rust accepts in a pattern. */
export type PatConst = LitExpr | PathExpr | (UnaryExpr<LitExpr> & { readonly op: "-" });

export type Pattern =
  | { readonly kind: "wildcard" }
  /** `..` inside a tuple, tuple struct or slice pattern. */
  | { readonly kind: "rest" }
  | {
      readonly kind: "ident";
      readonly name: string;
      readonly byRef: boolean;
      readonly mutable: boolean;
      readonly sub: Pattern | null;
    }
  | { readonly kind: "const"; readonly value: PatConst }
  /** The pattern of an arm that takes one of these texts. `tested` is a name the function does not have. */
  | { readonly kind: "text"; readonly texts: readonly string[]; readonly tested: string }
  | {
      readonly kind: "range";
      readonly lo: PatConst | null;
      readonly hi: PatConst | null;
      readonly inclusive: boolean;
    }
  | { readonly kind: "path"; readonly path: Path }
  | { readonly kind: "tupleStruct"; readonly path: Path; readonly elems: readonly Pattern[] }
  | {
      readonly kind: "struct";
      readonly path: Path;
      readonly fields: readonly FieldPattern[];
      /** Ends with `..`. */
      readonly rest: boolean;
    }
  | { readonly kind: "tuple"; readonly elems: readonly Pattern[] }
  | { readonly kind: "slice"; readonly elems: readonly Pattern[] }
  | { readonly kind: "ref"; readonly mutable: boolean; readonly inner: Pattern }
  | { readonly kind: "or"; readonly alts: readonly Pattern[] };

export interface FieldPattern {
  readonly name: string;
  readonly pat: Pattern;
}

// ---------------------------------------------------------------- statements

export type Stmt =
  | {
      readonly kind: "let";
      readonly pat: Pattern;
      readonly ty: Type | null;
      readonly init: Expr | null;
    }
  /** `let pat = init else { … };` The block does not reach its end. */
  | { readonly kind: "letElse"; readonly pat: Pattern; readonly init: Expr; readonly orElse: Block }
  /**
   * `semi: false` is legal for block-like expressions only, whose value is then `()`.
   * The value of a block is its `tail`, not a statement.
   */
  | { readonly kind: "expr"; readonly expr: Expr; readonly semi: boolean }
  | { readonly kind: "item"; readonly item: Item }
  | { readonly kind: "empty" };

// ---------------------------------------------------------------- items

export type Visibility = "private" | "crate" | "super" | "pub";

export type Attr =
  /** `#[meta]`, or `#![meta]` at the top of a file. */
  | { readonly kind: "meta"; readonly meta: Meta }
  /** `/// text`, or `//! text` at the top of a file; one comment line per text line. */
  | { readonly kind: "doc"; readonly text: string };

export type Meta =
  | { readonly kind: "word"; readonly path: Path }
  | { readonly kind: "list"; readonly path: Path; readonly items: readonly Meta[] }
  | { readonly kind: "value"; readonly path: Path; readonly value: Lit }
  | { readonly kind: "lit"; readonly value: Lit };

interface ItemBase {
  readonly attrs: readonly Attr[];
  readonly vis: Visibility;
}

export type UseTree =
  | { readonly kind: "path"; readonly path: readonly string[]; readonly alias: string | null }
  | { readonly kind: "glob"; readonly path: readonly string[] }
  | { readonly kind: "group"; readonly path: readonly string[]; readonly items: readonly UseTree[] };

export interface FieldDef {
  readonly attrs: readonly Attr[];
  readonly vis: Visibility;
  readonly name: string;
  readonly ty: Type;
}
export interface TupleFieldDef {
  readonly attrs: readonly Attr[];
  readonly vis: Visibility;
  readonly ty: Type;
}

export type VariantData =
  | { readonly kind: "unit" }
  | { readonly kind: "tuple"; readonly fields: readonly TupleFieldDef[] }
  | { readonly kind: "named"; readonly fields: readonly FieldDef[] };

export interface Variant {
  readonly attrs: readonly Attr[];
  readonly name: string;
  readonly data: VariantData;
  readonly discriminant: Expr | null;
}

export type SelfParam =
  | { readonly kind: "value"; readonly mutable: boolean }
  | { readonly kind: "ref"; readonly mutable: boolean; readonly lifetime: string | null };

export interface FnParam {
  readonly pat: Pattern;
  readonly ty: Type;
}

export interface FnItem extends ItemBase {
  readonly kind: "fn";
  readonly isConst: boolean;
  readonly name: string;
  readonly generics: Generics;
  readonly self: SelfParam | null;
  readonly params: readonly FnParam[];
  readonly ret: Type | null;
  /** `null` is legal in a trait only. */
  readonly body: Block | null;
}

export interface ConstItem extends ItemBase {
  readonly kind: "const";
  /** `_` is allowed. */
  readonly name: string;
  readonly ty: Type;
  /** `null` is legal in a trait only. */
  readonly value: Expr | null;
}

export interface TypeAliasItem extends ItemBase {
  readonly kind: "typeAlias";
  readonly name: string;
  readonly generics: Generics;
  /** Legal in a trait only. */
  readonly bounds: readonly Bound[];
  /** `null` is legal in a trait only. */
  readonly ty: Type | null;
}

export interface MacroItem extends ItemBase {
  readonly kind: "macroItem";
  readonly call: MacroCall;
}

/** What may appear inside an `impl` or a `trait`. */
export type AssocItem = FnItem | ConstItem | TypeAliasItem | MacroItem;

export type Item =
  | AssocItem
  | (ItemBase & { readonly kind: "use"; readonly tree: UseTree })
  | (ItemBase & { readonly kind: "externCrate"; readonly name: string })
  /** `items: null` is the declaration `mod name;`. */
  | (ItemBase & { readonly kind: "mod"; readonly name: string; readonly items: readonly Item[] | null })
  | (ItemBase & {
      readonly kind: "struct";
      readonly name: string;
      readonly generics: Generics;
      readonly data: VariantData;
    })
  | (ItemBase & {
      readonly kind: "enum";
      readonly name: string;
      readonly generics: Generics;
      readonly variants: readonly Variant[];
    })
  | (ItemBase & {
      readonly kind: "impl";
      readonly generics: Generics;
      readonly trait: Path | null;
      readonly self: Type;
      readonly items: readonly AssocItem[];
    })
  | (ItemBase & {
      readonly kind: "trait";
      readonly name: string;
      readonly generics: Generics;
      readonly supers: readonly Bound[];
      readonly items: readonly AssocItem[];
    })
  | (ItemBase & {
      readonly kind: "static";
      readonly name: string;
      readonly ty: Type;
      readonly value: Expr;
    });

export interface RustFile {
  /** Inner attributes: `#![…]` and `//! …`. */
  readonly attrs: readonly Attr[];
  readonly items: readonly Item[];
}

export type ItemOf<K extends Item["kind"]> = Extract<Item, { readonly kind: K }>;
export type ExprOf<K extends Expr["kind"]> = Extract<Expr, { readonly kind: K }>;
