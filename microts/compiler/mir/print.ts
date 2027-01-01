/**
 * The text form of MIR. It is the format of golden tests and the input of mir/parse.ts:
 * parsing the text of a program gives an equal program, except for spans, and a place
 * gets its `ty` from `placeType`.
 *
 * Lexical rules
 * - A line break ends a statement or declaration; every other blank only separates
 *   tokens. `//` starts a comment that reaches to the end of the line.
 * - Name   = an identifier (`ID_Start | $ | _`, then `ID_Continue | $`), or a JSON string
 *            for any other name.
 * - Word   = identifiers joined by "-" (`unit-setup`, `call-overlap`).
 * - Int    = ["-"] digits.
 * - Float  = ["-"] digits with a fraction, an exponent or both | "nan" | "inf" | "-inf".
 * - String = a JSON string.
 * - A name after `_N:` with no blank before it is the name of the local; the ":" of a
 *   type annotation has a blank after it.
 * - After the "." of a projection, digits are a whole Int: `_1.0.1` is two projections.
 *
 * References
 *   Ref        = Name [ "#" Int ]          the number is present when the table has the name twice
 *   FnRef      = "@" ( Name | identifier { "." identifier } ) [ "#" Int ]
 *   CapRef     = "%" Ref
 *   Local      = "_" Int
 *   Label      = "'l" Int
 * The number of a reference is the position of the declaration among those of its kind,
 * from 0. Dense tables are printed in id order, so there it is the id; for a struct, enum,
 * union or newtype it is the place in the table, not the id the interner gave. The name
 * and the number have to agree. An id outside its table prints as `_#id`, which the parser
 * rejects.
 *
 * Program
 *   Program    = "mir" "phase=" Word "dialect=" Word { Decl } Entry { Fn }
 *   Decl       = Struct | Enum | Union | Newtype | Sum | Cap | Unit | Cell | Reaction
 *              | Task | Handler | Static | Extern | Export          printed in this order
 *   Struct     = [ "recursive" ] "struct" Ref "{" [ Field { "," Field } ] "}"
 *                a recursive shape is identified by its declaration, which is always
 *                numbered; every other shape by its fields
 *   Field      = [ "boxed" ] [ "readonly" ] [ "optional" ] Name ":" Type
 *                Type is the stored type: of an optional field, an option. "?" can be left
 *                out there, and "optional x: never" is stored as unit
 *   Enum       = "enum" Ref "{" [ Name "=" (String | Number) { "," … } ] "}"
 *   Union      = "union" Ref "by" Name "{" [ Name "=" String ":" Type { "," … } ] "}"
 *   Newtype    = "newtype" Ref [ "of" String ] "=" Type [ "unit" Word ]
 *                "of" gives the source name when it is not the name of the layout
 *   Sum        = "sum" Ref Word "{" [ SumVariant { "," SumVariant } ] "}"
 *   SumVariant = Name [ "{" Name ":" Type { "," Name ":" Type } "}" ]
 *   Cap        = "cap" CapRef ( "unit" Ref | "ui" | "sched" | "host" | "extern" Int )
 *   Unit       = "unit" Ref "{" NL
 *                  "kind" Word NL [ "parent" Ref "via" Word NL ]
 *                  "storage" ( "singleton" | "arena" | "pool" "(" Int ")" ) NL "cap" CapRef NL
 *                  [ "cells" Refs NL ] [ "reactions" Refs NL ] [ "tasks" Refs NL ]
 *                  { "child" Ref "via" Word [ "controller" Ref ] NL }
 *                  "setup" FnRef NL "dispose" FnRef NL [ "def" Int NL ] "}"
 *   Refs       = Ref { "," Ref }
 *   Cell       = "cell" Ref ":" Type "unit" Ref "kind" CellKind
 *   CellKind   = "signal" "(" Equals ")" | "ref" "(" ( "deep" | "shallow" ) ")"
 *              | "memo" "(" Ref "," Equals ")" | "computed" "(" Ref ")" | "plain" | "prop" | "node"
 *   Equals     = "identity" | "never" | FnRef
 *   Reaction   = "reaction" Ref "{" NL
 *                  "unit" Ref NL "role" Word NL "body" FnRef NL
 *                  [ "reads" DepKey { "," DepKey } NL ] [ "writes" DepKey { "," DepKey } NL ]
 *                  "dynamicDeps" Bool NL "info" Info NL "}"
 *   DepKey     = Ref { "." Name | "[*]" }
 *   Info       = "solid" "firstRun=" Word "explicitDeps=" Bool "defer=" Bool
 *              | "vue" "flush=" Word "explicitDeps=" Bool "immediate=" Bool "once=" Bool
 *   Task       = "task" Ref "unit" Ref "fn" FnRef "result" Type
 *                [ "state" Type ] [ "cell" Ref ] [ "resume" FnRef ]
 *   Handler    = "handler" Ref "unit" Ref "fn" FnRef "on" Word String
 *   Static     = "static" Ref ":" Type "=" ( "const" Tree | "bytes" String )
 *   Tree       = Bare | [ Name ] "[" [ Tree { "," Tree } ] "]"
 *   Extern     = "extern" Name "module" Int "cap" CapRef "{" [ FnRef { "," FnRef } ] "}"
 *   Export     = "export" "state" Name "=" Ref [ "writable" ] | "export" "fn" Name "=" FnRef
 *   Entry      = "entry" "init=" FnRef [ "unmount=" FnRef ] [ "runReaction=" FnRef ]
 *                [ "runHandler=" FnRef ] [ "resumeTask=" FnRef ]
 *
 * Types
 *   Type       = Atom { "?" }              "?" is an option
 *   Atom       = "error" | "never" | "unit" | "bool" | "i8" … "u64" | "usize" | "f32" | "f64"
 *              | "str" | "noderef" | "view" | "[" Type "]" | "[" Type ";" Int "]"
 *              | "(" [ Type { "," Type } ] ")" | "cap" "<" Type "," Int ">" | "task" "<" Type ">"
 *              | "unitref" "<" Ref ">" | Name
 *              | ( "struct" | "enum" | "union" | "newtype" | "sum" ) Name "#" Int
 *                the long form: another nominal type or a word of RESERVED_TYPE_NAMES has the name
 *   Kinds that are not MIR types print as `fn<…>`, `async fn<…>`, `cellref<…>` and
 *   `param<…>`; the parser does not read them.
 *
 * Functions
 *   Fn         = "fn" FnRef "(" [ LocalDecl { "," LocalDecl } ] ")" "->" Type "role=" Word [ "async" ]
 *                [ "caps=[" CapRef Word { "," CapRef Word } "]" ] [ "labels=" Int ] [ "def=" Int ]
 *                [ "{" NL { "local" LocalDecl NL } { Stmt NL } "}" ]      no braces: a null body
 *   LocalDecl  = [ "mut" ] Local [ ":" Name ] ":" [ "&" | "&mut" ] Type
 *                "mut" is `mutable`, "&" the binding "ref", "&mut" the binding "mut"
 *   "local" lists the locals that no parameter, `let` or loop declares.
 *
 * Statements
 *   Stmt       = "let" LocalDecl [ "=" Rvalue ] | Place "=" Rvalue | "eval" Rvalue
 *              | "if" Operand Block [ "else" Block ]
 *              | "match" Place "{" NL { Pattern "=>" Block NL } "}"
 *              | "loop" Label Block
 *              | "for" Label LocalDecl "in" [ "reverse" ] "range" "(" Operand "," Operand ")" Block
 *              | "for" Label LocalDecl [ "," LocalDecl ] "in" "each" Place Block      item, index
 *              | "block" [ Label ] Block | "break" Label | "continue" Label
 *              | "return" [ Operand ] | "trap" Word
 *   Block      = "{" NL { Stmt NL } "}"
 *   Pattern    = "variant" Name | "some" | "none" | "const" Bare { "," Bare } | "default"
 *
 * Rvalues
 *   Rvalue     = Operand | Unary Operand | Binary Operand "," Operand
 *              | "cast" "<" Type ">" "(" Operand ")"
 *              | "make" ( "struct" | "tuple" | "fixed" | "some" | "newtype" ) Type Items
 *              | "make" ( "union" | "sum" ) Type "::" Name Items
 *              | "array" "<" Type ">" "[" [ Operands ] "]"
 *              | "call" FnRef "(" [ Operands ] ")"
 *              | "rt" RtOp [ "<" Type { "," Type } ">" ] [ "[" RtStatic { "," RtStatic } "]" ]
 *                "(" [ Operands ] ")" ":" Type
 *              | "await" Wait | "ref" [ "mut" ] Place | "clone" "[" Word "]" "(" Operand ")"
 *   Unary, Binary, RtOp = the names of MirUnaryOp, MirBinaryOp and RT_OPS
 *   Operands   = Operand { "," Operand }
 *   Items      = "{" [ [ Name "=" ] Operand { "," [ Name "=" ] Operand } ] "}"
 *   RtStatic   = ( "cell" | "reaction" | "unit" | "task" | "handler" | "static" ) Ref
 *              | "fn" FnRef | "name" String | "int" Number
 *   Wait       = "frames" "(" Operand ")" | "after" "(" Operand ")" | "until" FnRef "(" [ Operands ] ")"
 *              | "task" "(" Operand ")" | "join" "(" Operand ")"
 *              | ( "all" | "any" ) "(" [ Wait { "," Wait } ] ")" | "flush"
 *
 * Operands and places
 *   Operand    = ( "read" | "copy" | "move" ) Place | "&" Place | "&" "mut" Place | Const
 *   Place      = Base { "." Name | "." Int | "[" Operand "]" | "as" Name | "?" | ".inner()"
 *              | ".unit" "(" Operand ")" | ".cell" "(" Ref ")" }
 *                field, tupleField, index, variant, some, inner, unit, cell
 *   Base       = Local | "cell" "(" Ref "@" Operand ")" | "cap" "(" CapRef ")" | "static" "(" Ref ")"
 *   Const      = "true" | "false" | String | "unit"        of the types bool, str and unit
 *              | Int IntType | Float FloatType | Type "::" Name | "singleton" "<" Ref ">"
 *              | Bare ":" Type
 *   Bare       = "true" | "false" | Int | Float | String | "unit" | "none" | "singleton"
 *              | "enum" "(" Int ")" | Type "::" Name       a variant by index or by name
 */

import type { TyId } from "../support/ids.ts";
import { Writer } from "../support/writer.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { MirFn, MirProgram, MirStmt, Operand, Place, Rvalue } from "./nodes.ts";
import { BodyPrinter } from "./print-body.ts";
import { DeclPrinter } from "./print-decl.ts";
import { MirNames, type PrintTables } from "./print-names.ts";

export { type PrintTables, RESERVED_TYPE_NAMES } from "./print-names.ts";

export interface PrintMirOptions {
  /** Appends `// file:start-end` to the first line of each statement with a span. */
  readonly spans?: boolean;
}

const INDENT = "  ";

/** The whole program; the text ends with a line break. */
export function printProgram(program: MirProgram, types: TypeInterner, options: PrintMirOptions = {}): string {
  const names = new MirNames(program);
  const body = new BodyPrinter(types, names, options.spans === true);
  const out = new Writer(INDENT);
  out.line(`mir phase=${program.phase} dialect=${program.dialect}`).line();
  new DeclPrinter(types, names, body).program(out, program);
  let first = true;
  for (const fn of program.fns) {
    if (!first) out.line();
    first = false;
    body.fn(out, fn);
  }
  return out.toString();
}

// The functions below print a part of a program. `tables` is the program it is from, or
// the builder of a program under construction. The text has no line break at its end.

export function printFn(fn: MirFn, tables: PrintTables, types: TypeInterner, options: PrintMirOptions = {}): string {
  const out = new Writer(INDENT);
  bodyPrinter(tables, types, options).fn(out, fn);
  return out.toString().trimEnd();
}

/** `fn` is the function the statement is in: it declares the locals. */
export function printStmt(stmt: MirStmt, fn: MirFn, tables: PrintTables, types: TypeInterner, options: PrintMirOptions = {}): string {
  const out = new Writer(INDENT);
  bodyPrinter(tables, types, options).stmt(out, fn, stmt);
  return out.toString().trimEnd();
}

export function printRvalue(value: Rvalue, tables: PrintTables, types: TypeInterner): string {
  return bodyPrinter(tables, types).rvalue(value);
}

export function printOperand(operand: Operand, tables: PrintTables, types: TypeInterner): string {
  return bodyPrinter(tables, types).operand(operand);
}

export function printPlace(place: Place, tables: PrintTables, types: TypeInterner): string {
  return bodyPrinter(tables, types).place(place);
}

export function printType(ty: TyId, tables: PrintTables, types: TypeInterner): string {
  return bodyPrinter(tables, types).type(ty);
}

function bodyPrinter(tables: PrintTables, types: TypeInterner, options: PrintMirOptions = {}): BodyPrinter {
  return new BodyPrinter(types, new MirNames(tables), options.spans === true);
}
