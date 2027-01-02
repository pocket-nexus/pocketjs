import { assert } from "./assert.ts";

/**
 * Builds indented text. Indentation is added when a line receives its first character,
 * lines end in "\n", and blanks at the end of a line are removed. A "\n" inside written
 * text starts a new indented line, so a literal that contains a line break must be
 * escaped by the caller.
 */
export class Writer {
  private readonly finished: string[] = [];
  private current = "";
  private depth = 0;

  constructor(private readonly unit = "    ") {}

  write(text: string): this {
    let from = 0;
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", from)) {
      this.append(text.slice(from, at));
      this.finished.push(trimBlanks(this.current));
      this.current = "";
      from = at + 1;
    }
    this.append(text.slice(from));
    return this;
  }

  /** Writes the text and ends the line. */
  line(text = ""): this {
    return this.write(text).write("\n");
  }

  indent(): this {
    this.depth++;
    return this;
  }

  dedent(): this {
    assert(this.depth > 0, "Writer.dedent without a matching indent");
    this.depth--;
    return this;
  }

  /** Runs `body` one level deeper. */
  block(body: () => void): this {
    this.indent();
    body();
    return this.dedent();
  }

  /** `open`, the body one level deeper on lines of its own, `close`; the line stays open. */
  enclose(open: string, close: string, body: () => void): this {
    return this.line(open).block(body).write(close);
  }

  /** Calls `each` for every item with `separator` written between two items. */
  join<T>(items: Iterable<T>, separator: string, each: (item: T, index: number) => void): this {
    let index = 0;
    for (const item of items) {
      if (index > 0) this.write(separator);
      each(item, index++);
    }
    return this;
  }

  toString(): string {
    return [...this.finished, trimBlanks(this.current)].join("\n");
  }

  private append(text: string): void {
    if (text === "") return;
    if (this.current === "") this.current = this.unit.repeat(this.depth);
    this.current += text;
  }
}

function trimBlanks(line: string): string {
  let end = line.length;
  while (end > 0 && (line[end - 1] === " " || line[end - 1] === "\t")) end--;
  return line.slice(0, end);
}
