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
 * - The "(" of `.inner(`, `.unit(` and `.cell(` comes without a blank. After a blank it is not
 *   a part of the place: `sortBy _0.unit (` sorts the field `unit`.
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
 *   Struct     = [ Nominal ] "struct" Ref [ "of" String ] "{" [ Field { "," Field } ] "}"
 *   Nominal    = "class" | "anonymous" | "recursive"
 *                the shape of a class, of a class without a name, and of a recursive type: it is
 *                identified by its declaration, which is always numbered, and "of" gives the
 *                source name when it is not the name of the layout; every other shape by its fields
 *   Field      = [ "boxed" ] [ "readonly" ] [ "optional" ] Name ":" Type
 *                Type is the stored type: of an optional field, an option. "?" can be left
 *                out there, and "optional x: never" is stored as unit
 *   Enum       = "enum" Ref "{" [ Name "=" Literal { "," Name "=" Literal } ] "}"
 *   Union      = "union" Ref "by" Name "{" [ Name "=" Literal ":" Type { "," … } ] "}"
 *   Literal    = String | Number | Bool
 *   Number     = Int | Float
 *   Bool       = "true" | "false"
 *   Newtype    = "newtype" Ref [ "of" String ] "=" Type [ "unit" Word ]
 *                "of" gives the source name when it is not the name of the layout
 *   Sum        = "sum" Ref Word "{" [ SumVariant { "," SumVariant } ] "}"
 *   SumVariant = Name [ "{" SumField { "," SumField } "}" ]
 *   SumField   = [ "boxed" ] Name ":" Type
 *   Cap        = "cap" CapRef ( "unit" Ref | "ui" | "sched" | "host" | "extern" Int )
 *   Unit       = "unit" Ref "{" NL
 *                  "kind" Word NL [ "lexical" Ref NL ] [ "link" Ref NL ]      a unit, a cell
 *                  "storage" ( "singleton" | "arena" | "pool" "(" Int ")" ) NL "cap" CapRef NL
 *                  [ "cells" Refs NL ] [ "reactions" Refs NL ] [ "tasks" Refs NL ]
 *                  { "child" Ref "via" Word [ "controller" Ref ] NL }
 *                  "setup" FnRef NL "dispose" FnRef NL [ "def" Int NL ] "}"
 *   Refs       = Ref { "," Ref }
 *   Cell       = "cell" Ref ":" Type "unit" Ref "kind" CellKind
 *   CellKind   = "signal" "(" Equals ")" | ( "ref" | "reactive" ) "(" ( "deep" | "shallow" ) ")"
 *              | "memo" "(" Ref "," Equals ")" | "computed" "(" Ref ")" | "plain" | "prop" | "node"
 *              | "link" | "rowItem" "(" ( "lent" | "owned" ) ")" | "reactionState" "(" Ref ")"
 *   Equals     = "identity" | "never" | FnRef
 *   Reaction   = "reaction" Ref "{" NL
 *                  "unit" Ref NL "role" Word NL "body" FnRef NL [ "refresh" FnRef NL ]
 *                  [ "reads" DepKey { "," DepKey } NL ] [ "writes" DepKey { "," DepKey } NL ]
 *                  "dynamicDeps" Bool NL "info" Info NL "}"
 *   DepKey     = Ref "@" Via { "." Name | "[" "*" "]" | "[" "length" "]" }      field, elem, length
 *   Via        = "self" | "up" "(" Int ")" | "singleton" | "dynamic"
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
 *   Type       = Atom { "?" [ "null" ] }   "?" is an option of undefined, "?null" one of null
 *   Atom       = "error" | "never" | "unit" | "null" | "bool" | "i8" … "u64" | "usize" | "f32" | "f64"
 *              | "str" | "noderef" | "view" | "[" Type "]" | "[" Type ";" Int "]"
 *              | "(" [ Type { "," Type } ] ")" | "cap" "<" Type "," Int ">" | "task" "<" Type ">"
 *              | "unitref" "<" Ref ">" | "unitdata" "<" Ref ">" | "instance" | Name
 *              | ( "struct" | "enum" | "union" | "newtype" | "sum" ) Name "#" Int
 *                the long form: another nominal type or a word of RESERVED_TYPE_NAMES has the name
 *   Kinds that are not MIR types print as `fn<…>`, `async fn<…>`, `cellref<…>` and
 *   `param<…>`; the parser does not read them.
 *
 * Functions
 *   Fn         = "fn" FnRef "(" [ LocalDecl { "," LocalDecl } ] ")" "->" Type "role=" Word [ "async" ]
 *                [ "retref=" ( "param" "(" Local ")" | "cap" "(" CapRef ")" ) ]
 *                [ "caps=[" CapRef Word { "," CapRef Word } "]" ] [ "labels=" Int ] [ "def=" Int ]
 *                [ "{" NL { "local" LocalDecl NL } { Stmt NL } "}" ]      no braces: a null body
 *   LocalDecl  = [ "mut" ] Local [ ":" Name ] ":" [ ( "&" | "&mut" ) [ "?" ] ] Type
 *                "mut" is `mutable`, "&" the binding "ref", "&mut" the binding "mut", "?" `optional`
 *   "local" lists the locals that no parameter and no statement declares. Statements
 *   declare locals in `let`, `for`, `unwrap`, `sortBy` and the arms of `match`.
 *
 * Statements
 *   Stmt       = "let" LocalDecl [ "=" Rvalue ] | Place "=" Rvalue | "eval" Rvalue
 *              | "if" Operand Block [ "else" Block ]
 *              | "match" Place [ "exhaustive" ] "{" NL { Pattern [ Binds ] "=>" Block NL } "}"
 *              | "unwrap" Pattern [ Binds ] "=" Place "else" "trap" Word
 *              | "loop" Label Block
 *              | "for" Label LocalDecl "in" [ "reverse" ] "range" "(" Operand "," Operand ")" Block
 *              | "for" Label LocalDecl [ "," LocalDecl ] "in" "each" Operand Block      item, index
 *              | "sortBy" Place "(" LocalDecl "," LocalDecl ")" "->" LocalDecl Block      a, b, result
 *              | "block" [ Label ] Block | "break" Label | "continue" Label
 *              | "return" [ Operand ] | "trap" Word [ Operand ]      reason, message
 *              | "note" [ "shared" ] Note "=" Place
 *   Block      = "{" NL { Stmt NL } "}"
 *   Pattern    = "variant" Name | "some" | "none" | "const" Bare { "," Bare } | "default"
 *   Binds      = "(" Bind { "," Bind } ")"      left out when there are none
 *   Bind       = [ Name "=" ] LocalDecl          the field of a sum variant comes first
 *
 * Rvalues
 *   Rvalue     = Operand [ Makes ] | Unary Operand | Binary Operand "," Operand
 *              | "cast" "<" Type ">" "(" Operand ")"
 *              | "make" ( "struct" | "tuple" | "fixed" | "some" | "newtype" ) Type Items [ Makes ]
 *              | "make" ( "union" | "sum" ) Type "::" Name Items [ Makes ]
 *              | "array" "<" Type ">" "[" [ Operands ] "]"
 *              | "call" FnRef "(" [ Operands ] ")"
 *              | "rt" RtOp [ "<" Type { "," Type } ">" ] [ "[" RtStatic { "," RtStatic } "]" ]
 *                "(" [ Operands ] ")" ":" Type [ Makes ]
 *              | "await" Wait | "ref" [ "mut" ] Place | "take" Place
 *              | "replace" Place "with" Operand | "clone" "[" Word "]" "(" Operand ")"
 *   Unary, Binary, RtOp = the names of MirUnaryOp, MirBinaryOp and RT_OPS
 *   Makes      = "makes" ( "array" | "deep" | ( "same" | "content" ) Note )
 *   Note       = "@" Int
 *   Operands   = Operand { "," Operand }
 *   Items      = "{" [ [ Name "=" ] Operand { "," [ Name "=" ] Operand } ] "}"
 *   RtStatic   = ( "cell" | "reaction" | "unit" | "task" | "handler" | "static" ) Ref
 *              | "fn" FnRef | "name" String | "int" Number
 *   Wait       = "frames" "(" Operand ")" | "after" "(" Operand ")" | "until" FnRef "(" [ Operands ] ")"
 *              | "task" "(" Operand ")" | "join" "(" Operand ")"
 *              | ( "all" | "any" ) "(" [ Wait { "," Wait } ] ")" | "flush"
 *              | "animation" "(" Operand ")" | "request" "(" Operand ")"
 *
 * Operands and places
 *   Operand    = ( "read" | "copy" | "move" ) Place | "&" Place | "&" "mut" Place | Const
 *   Place      = Base { "." Name | "." Int | "[" Operand "]" | "as" Name | "as" Name "::" Name
 *              | "?" | ".inner()" | ".unit" "(" Operand ")" | ".cell" "(" Ref ")" | Note }
 *                field, tupleField, index, variant, variantField, some, inner, unit, cell.
 *                One Note at most, which stands behind the projections that lead to its object.
 *                The operand of an index, a unit and a cell base is a Const or a read or
 *                copy of a Local
 *   Base       = Local | "cell" "(" Ref "@" Operand [ "," ( "untracked" | "raw" ) ] ")"
 *                without a word the access is "tracked"
 *              | "cap" "(" CapRef ")" | "static" "(" Ref ")"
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
