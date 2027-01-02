/**
 * Traversal of MIR bodies.
 *
 * Operands and places nest: an `index` or `unit` projection and a `cell` base hold an
 * operand, which may read a local. Every function below reaches the nested ones, each
 * before the operand or place that holds it, in the order of evaluation. None of the statement functions enters the
 * nested blocks of a statement; `forEachStmt` and `rewriteBlock` do.
 *
 * The mutators replace the fields of a statement and build new rvalues, operands and
 * places. They never change a place object, which two statements may share.
 */

export * from "./rewrite.ts";
export * from "./walk.ts";
