/**
 * The parser of the MIR text form, the inverse of print.ts, whose comment has the
 * grammar. Tests of passes write their input in this form.
 *
 * The text is read in steps, each over every declaration, and a step with errors is the
 * last one: a missing declaration would make every use of it an error.
 * 1. The index: names and positions of the declarations.
 * 2. Nominal types, into a new TypeInterner.
 * 3. The other tables.
 * 4. Functions. The type of a place follows from the tables of the steps before.
 *
 * The parser accepts more than the printer writes: declarations in any order, `{}` for an
 * empty block on one line, `tracked` as the access of a cell, and a function without
 * `labels=`, whose label count is then one more than its greatest label. It checks what a
 * program needs to exist, that is names, and types of places; the rest is the verifier's
 * task.
 */

import type { Dialect } from "../hir/nodes.ts";
import { type FileId, idOf, IndexVec } from "../support/ids.ts";
import { SourceMap, Span } from "../support/span.ts";
import { TypeInterner } from "../types/interner.ts";
import { lex, type LexError } from "./lex.ts";
import type { MirPhase, MirProgram } from "./nodes.ts";
import { FnParser } from "./parse-body.ts";
import { Cursor, ParseFailure } from "./parse-cursor.ts";
import { DeclParser } from "./parse-decl.ts";
import { ConstParser } from "./parse-expr.ts";
import { indexDecls, RefParser } from "./parse-index.ts";
import { TypeParser } from "./parse-type.ts";
import { DIALECTS, PHASES } from "./parse-words.ts";

export interface ParseMirOptions {
  /** The file of every span. Default 0: the text is the first file of a SourceMap. */
  readonly file?: FileId;
}

export interface ParseError {
  /** 1-based, in UTF-16 units. */
  readonly line: number;
  readonly column: number;
  readonly message: string;
  readonly span: Span;
}

export type ParseMirResult =
  | { readonly program: MirProgram; readonly types: TypeInterner }
  /** Not empty, in text order. */
  | { readonly errors: readonly ParseError[] };

export function parseMir(text: string, { file = idOf<FileId>(0) }: ParseMirOptions = {}): ParseMirResult {
  const errors = new Errors(text, file);
  const { tokens, errors: lexical } = lex(text);
  for (const error of lexical) errors.add(error);
  const types = new TypeInterner();
  const program = errors.any ? null : readProgram(new Cursor(text, tokens, file), types, errors);
  return program === null || errors.any ? { errors: errors.sorted() } : { program, types };
}

/** The phase the first line of a text states. Null when it states none; `parseMir` reports why. */
export function phaseOf(text: string): MirPhase | null {
  const header = new Errors(text, idOf<FileId>(0)).recover(() => readHeader(new Cursor(text, lex(text).tokens, idOf<FileId>(0))));
  return header?.phase ?? null;
}

/** `line:column: message` */
export function formatParseError({ line, column, message }: ParseError): string {
  return `${line}:${column}: ${message}`;
}

/** Null when a step reported an error. */
function readProgram(cursor: Cursor, interner: TypeInterner, errors: Errors): MirProgram | null {
  const recover = (run: () => void) => void errors.recover(run);
  const header = errors.recover(() => readHeader(cursor));
  if (header === null) return null;
  const index = errors.recover(() => indexDecls(cursor, recover));
  if (index === null || errors.any) return null;

  const refs = new RefParser(cursor, index);
  const types = new TypeParser(cursor, refs, interner);
  types.declarations(recover);
  if (errors.any) return null;

  const decls = new DeclParser(cursor, refs, types, new ConstParser(cursor, refs, types, interner), interner);
  decls.declarations(recover);
  const { caps, units, cells, reactions, tasks, handlers, statics, externs, exports, entry } = decls;
  if (entry === null || errors.any) return null;

  const fns: MirProgram["fns"] = new IndexVec();
  const program: MirProgram = {
    ...header, types: types.nominal, caps, units, cells, reactions, tasks, handlers, fns, statics, externs, exports, entry,
  };
  for (const [id, { rest }] of index.fns.sites.entries()) {
    recover(() => void fns.push(cursor.at(rest, () => new FnParser(cursor, refs, types, interner, program).fn(id))));
  }
  return program;
}

function readHeader(cursor: Cursor): { readonly phase: MirPhase; readonly dialect: Dialect } {
  cursor.skipNewlines();
  for (const word of ["mir", "phase"]) cursor.word(word);
  cursor.punct("=");
  const phase = cursor.choice(PHASES, "a phase");
  cursor.word("dialect");
  cursor.punct("=");
  const dialect = cursor.choice(DIALECTS, "a dialect");
  cursor.endOfLine();
  return { phase, dialect };
}

class Errors {
  private readonly found = new Map<string, LexError>();

  constructor(
    private readonly text: string,
    private readonly file: FileId,
  ) {}

  get any(): boolean {
    return this.found.size > 0;
  }

  /** Two steps can meet the same error. */
  add(error: LexError): void {
    this.found.set(`${error.start} ${error.message}`, error);
  }

  /** Null when `run` fails; the failure becomes an error. */
  recover<T>(run: () => T): T | null {
    try {
      return run();
    } catch (e) {
      if (!(e instanceof ParseFailure)) throw e;
      if (e.message !== null) this.add({ message: e.message, start: e.start, end: e.end });
      return null;
    }
  }

  sorted(): ParseError[] {
    const sources = new SourceMap();
    const text = sources.addFile("", this.text);
    return [...this.found.values()]
      .sort((a, b) => a.start - b.start)
      .map(({ message, start, end }) => ({ ...sources.position(text, start), message, span: Span.of(this.file, start, end) }));
  }
}
