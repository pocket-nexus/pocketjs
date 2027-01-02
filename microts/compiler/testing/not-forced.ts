// The marker of a case that is not compiled with forced forms. It is a comment line before the
// first statement of the entry:
//
//   // @not-forced: reason                      with none of the forms
//   // @not-forced state.scope, dyn.tree: reason   with no set that has one of the names
//
// A marker in another place or form is an error. If it were ignored, the case would be forced
// against what its author wrote, and its difference would look like a defect of the compiler.

import ts from "typescript";
import { type ForceName, forceNames, type ForceSet, isForceName } from "../driver/force.ts";

const MARKER = "@not-forced";

/** The case observes what a choice of the compiler costs, and not only what the program computes. */
export interface NotForced {
  /** The names the case is not compiled with. Null: with none of them. */
  readonly names: ForceSet | null;
  readonly reason: string;
}

/** Reports a mistake at a position of the file. */
export type FailAt = (position: number, message: string) => never;

/** The marker of the entry of a case. */
export function notForcedMarker(file: ts.SourceFile, fail: FailAt): NotForced | undefined {
  const [marker, ...others] = markersOf(file);
  if (marker === undefined) return undefined;
  const body = file.statements[0]?.getStart(file) ?? file.end;
  const late = [marker, ...others].find(({ pos }) => pos >= body);
  if (late !== undefined) fail(late.pos, `the marker ${MARKER} is about the whole case and stands before the first statement`);
  const [second] = others;
  if (second !== undefined) fail(second.pos, `a case takes one marker ${MARKER}`);
  return parsed(marker, fail);
}

/** A module the entry imports has no marker: the one of the entry is about all modules of the case. */
export function refuseNotForced(file: ts.SourceFile, fail: FailAt): void {
  const [marker] = markersOf(file);
  if (marker !== undefined) fail(marker.pos, `the marker ${MARKER} is about the whole case and stands before the first statement of its entry`);
}

interface Marker {
  readonly pos: number;
  /** The text of a comment line behind the slashes. Null for a comment of another form. */
  readonly text: string | null;
}

function parsed({ pos, text }: Marker, fail: FailAt): NotForced {
  const form = `"// ${MARKER}: <reason>" or "// ${MARKER} <names>: <reason>"`;
  if (text === null) return fail(pos, `the marker ${MARKER} is a comment line of its own: ${form}`);
  const rest = text.slice(MARKER.length);
  if (rest !== "" && rest.trimStart() === rest && !rest.startsWith(":")) fail(pos, `a space or a colon follows the marker ${MARKER}: ${form}`);
  const colon = rest.indexOf(":");
  const reason = rest.slice(colon + 1).trim();
  if (colon < 0 || reason === "") fail(pos, `the marker must give a reason: ${form}`);
  const list = rest.slice(0, colon).trim();
  if (list === "") return { names: null, reason };
  const names = list.split(",").map((part): ForceName => {
    const name = part.trim();
    return isForceName(name) ? name : fail(pos, `the marker ${MARKER} has the unknown name "${name}"; the names are ${forceNames().join(", ")}`);
  });
  return { names: new Set(names), reason };
}

/** The comments with a line that begins with the marker, in the order of the text. */
function markersOf(file: ts.SourceFile): readonly Marker[] {
  if (!file.text.includes(MARKER)) return [];
  return commentsOf(file).flatMap(({ pos, end, kind }): Marker[] => {
    const comment = file.text.slice(pos, end);
    const text = comment.slice(2).trim();
    if (kind === ts.SyntaxKind.SingleLineCommentTrivia && text.startsWith(MARKER)) return [{ pos, text }];
    return comment.split("\n").some((line) => withoutFrame(line).startsWith(MARKER)) ? [{ pos, text: null }] : [];
  });
}

/** A line of a comment without the characters that draw the comment. */
function withoutFrame(line: string): string {
  let start = 0;
  while (start < line.length && (line[start] === "/" || line[start] === "*" || line[start]?.trim() === "")) start++;
  return line.slice(start);
}

/** Every comment of the file. Comments are between tokens, so a text or a template that looks like one is none. */
function commentsOf(file: ts.SourceFile): readonly ts.CommentRange[] {
  const comments = new Map<number, ts.CommentRange>();
  const nodes: ts.Node[] = [file];
  for (let node = nodes.pop(); node !== undefined; node = nodes.pop()) {
    // The token behind a documentation comment has the comment before it, as it has any other.
    if (ts.isJSDoc(node)) continue;
    const children = node.getChildren(file);
    nodes.push(...children);
    if (children.length > 0) continue;
    const start = node.getFullStart();
    for (const range of [...(ts.getTrailingCommentRanges(file.text, start) ?? []), ...(ts.getLeadingCommentRanges(file.text, start) ?? [])]) comments.set(range.pos, range);
  }
  return [...comments.values()].sort((a, b) => a.pos - b.pos);
}
