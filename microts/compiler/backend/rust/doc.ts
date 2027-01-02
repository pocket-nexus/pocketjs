import { assert, unreachable } from "../../support/assert.ts";
import { Writer } from "../../support/writer.ts";

// Layout documents. The syntax printers describe where a construct may break; `layout`
// decides: a group is printed on one line when it fits in the width, otherwise every
// `line` directly in it becomes a line break. A string is literal text.

export type Doc =
  | string
  | { readonly kind: "concat"; readonly parts: readonly Doc[] }
  /** One level deeper. */
  | { readonly kind: "nest"; readonly doc: Doc }
  | { readonly kind: "group"; readonly doc: Doc }
  /** `flat` when the enclosing group is on one line, a line break otherwise. */
  | { readonly kind: "line"; readonly flat: string }
  /** Always a line break, and so breaks every group around it. */
  | { readonly kind: "hardline" }
  /** Text present only when the enclosing group is broken. */
  | { readonly kind: "ifBroken"; readonly text: string }
  /** Comma-separated texts, as many per line as fit. */
  | { readonly kind: "fill"; readonly items: readonly string[] };

export const line: Doc = { kind: "line", flat: " " };
export const softline: Doc = { kind: "line", flat: "" };
export const hardline: Doc = { kind: "hardline" };

export function concat(...parts: readonly Doc[]): Doc {
  return sequence(parts);
}
/** `concat` of a list whose length the program decides: an argument list has a limit in the engine. */
export function sequence(parts: readonly Doc[]): Doc {
  return { kind: "concat", parts };
}
export function nest(...parts: readonly Doc[]): Doc {
  return { kind: "nest", doc: concat(...parts) };
}
export function group(...parts: readonly Doc[]): Doc {
  return { kind: "group", doc: concat(...parts) };
}
export function join(items: readonly Doc[], separator: Doc): Doc {
  return sequence(items.flatMap((item, i) => (i === 0 ? [item] : [separator, item])));
}

export interface ListOptions {
  /** A blank inside the delimiters when on one line, as in `S { a }`. */
  readonly padded?: boolean;
  /** Write a comma after the last item when broken. Default true. */
  readonly trailingComma?: boolean;
}

/** A delimited comma list: on one line, or one item per line. */
export function list(open: string, items: readonly Doc[], close: string, options: ListOptions = {}): Doc {
  if (items.length === 0) return open + close;
  const edge = options.padded === true ? line : softline;
  const trailing: Doc = options.trailingComma === false ? "" : { kind: "ifBroken", text: "," };
  return group(open, nest(edge, join(items, concat(",", line)), trailing), edge, close);
}

/** A delimited comma list of short texts: on one line, or several items per line. */
export function filledList(open: string, items: readonly string[], close: string): Doc {
  return group(open, nest(softline, { kind: "fill", items }, { kind: "ifBroken", text: "," }), softline, close);
}

/** `open`, one item per line, `close`; always broken unless empty. */
export function bracedLines(items: readonly Doc[], separator: Doc = hardline): Doc {
  if (items.length === 0) return "{}";
  return concat("{", nest(hardline, join(items, separator)), hardline, "}");
}

const INDENT = 4;

interface Command {
  readonly depth: number;
  readonly flat: boolean;
  readonly doc: Doc;
}

export function layout(doc: Doc, width: number): string {
  const writer = new Writer(" ".repeat(INDENT));
  const stack: Command[] = [{ depth: 0, flat: false, doc }];
  let writerDepth = 0;
  let column = 0;

  const text = (value: string): void => {
    writer.write(value);
    column += value.length;
  };
  const newline = (depth: number): void => {
    writer.line();
    for (; writerDepth < depth; writerDepth++) writer.indent();
    for (; writerDepth > depth; writerDepth--) writer.dedent();
    column = depth * INDENT;
  };

  for (let command = stack.pop(); command !== undefined; command = stack.pop()) {
    const { depth, flat, doc: current } = command;
    if (typeof current === "string") {
      assert(!current.includes("\n"), "text of a layout document contains a line break");
      text(current);
      continue;
    }
    switch (current.kind) {
      case "concat":
        pushParts(stack, current.parts, depth, flat);
        break;
      case "nest":
        stack.push({ depth: depth + 1, flat, doc: current.doc });
        break;
      case "group": {
        const onOneLine: Command = { depth, flat: true, doc: current.doc };
        stack.push(flat || fits(width - column, onOneLine, stack) ? onOneLine : { ...onOneLine, flat: false });
        break;
      }
      case "line":
        if (flat) text(current.flat);
        else newline(depth);
        break;
      case "hardline":
        newline(depth);
        break;
      case "ifBroken":
        if (!flat) text(current.text);
        break;
      case "fill":
        current.items.forEach((item, i) => {
          if (i > 0) {
            text(",");
            // One column is kept for the comma after the item.
            if (flat || column + 1 + item.length + 1 <= width) text(" ");
            else newline(depth);
          }
          text(item);
        });
        break;
      default:
        unreachable(current, "layout document");
    }
  }
  return writer.toString();
}

function pushParts(stack: Command[], parts: readonly Doc[], depth: number, flat: boolean): void {
  for (let i = parts.length - 1; i >= 0; i--) {
    const doc = parts[i];
    if (doc !== undefined) stack.push({ depth, flat, doc });
  }
}

/**
 * Whether the candidate, printed flat, and what follows it up to the next possible line
 * break fit in `room` columns. `rest` is the command stack below the candidate.
 */
function fits(room: number, candidate: Command, rest: readonly Command[]): boolean {
  const own: Command[] = [candidate];
  let next = rest.length;
  let inRest = false;
  let left = room;
  while (left >= 0) {
    let command = own.pop();
    if (command === undefined) {
      command = rest[--next];
      if (command === undefined) return true;
      inRest = true;
    }
    const { depth, flat, doc } = command;
    if (typeof doc === "string") {
      left -= doc.length;
      continue;
    }
    switch (doc.kind) {
      case "concat":
        pushParts(own, doc.parts, depth, flat);
        break;
      case "nest":
        own.push({ depth, flat, doc: doc.doc });
        break;
      case "group":
        // A group of the rest may still break, at its first `line`.
        own.push({ depth, flat: !inRest, doc: doc.doc });
        break;
      case "line":
        // Only the rest can be unflattened: the line ends there.
        if (!flat) return true;
        left -= doc.flat.length;
        break;
      case "hardline":
        return inRest;
      case "ifBroken":
        if (!flat) left -= doc.text.length;
        break;
      case "fill":
        left -= fillWidth(doc.items, left);
        break;
      default:
        unreachable(doc, "layout document");
    }
  }
  return false;
}

/** Width of a fill on one line; stops counting once it exceeds `limit`. */
function fillWidth(items: readonly string[], limit: number): number {
  let width = 0;
  for (const [i, item] of items.entries()) {
    width += item.length + (i > 0 ? 2 : 0);
    if (width > limit) break;
  }
  return width;
}
