import { describe, expect, test } from "bun:test";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import { idOf } from "../../../microts/compiler/support/ids.ts";
import type { FileId } from "../../../microts/compiler/support/ids.ts";
import { NO_SPAN, SourceMap, Span } from "../../../microts/compiler/support/span.ts";

function setup(text: string) {
  const sources = new SourceMap({ root: "/app" });
  const file = sources.addFile("/app/src/a.ts", text);
  /** The span of the first occurrence of a substring. */
  const at = (needle: string): Span => {
    const start = text.indexOf(needle);
    return Span.of(file, start, start + needle.length);
  };
  return { sources, file, at };
}

describe("positions", () => {
  test("every TypeScript line break starts a line", () => {
    const { sources, file } = setup("a\nb\r\nc\rd\u2028e\u2029f");
    const lines = [..."abcdef"].map((c) => sources.position(file, sources.file(file).text.indexOf(c)));
    expect(lines).toEqual([1, 2, 3, 4, 5, 6].map((line) => ({ line, column: 1 })));
  });

  test("offsets at a line break and at the end of the file", () => {
    const { sources, file } = setup("ab\ncd");
    expect(sources.position(file, 2)).toEqual({ line: 1, column: 3 });
    expect(sources.position(file, 3)).toEqual({ line: 2, column: 1 });
    expect(sources.position(file, 5)).toEqual({ line: 2, column: 3 });
    expect(() => sources.position(file, 6)).toThrow(CompilerBug);
    expect(() => sources.position(idOf<FileId>(9), 0)).toThrow(CompilerBug);
  });

  test("an empty file has one line", () => {
    const { sources, file } = setup("");
    expect(sources.format(Span.of(file, 0, 0))).toBe("src/a.ts:1:1");
    expect(sources.codeFrame(Span.of(file, 0, 0))).toBe("1 |\n  | ^");
  });

  test("format uses the root only for paths below it", () => {
    const { sources, at } = setup("x\n  y");
    expect(sources.format(at("y"))).toBe("src/a.ts:2:3");
    const other = sources.addFile("/application/b.ts", "");
    expect(sources.format(Span.of(other, 0, 0))).toBe("/application/b.ts:1:1");
    expect(sources.format(NO_SPAN)).toBe("<unknown>");
  });

  test("a path is registered once", () => {
    const { sources, file } = setup("x");
    expect(sources.addFile("/app/src/a.ts", "x")).toBe(file);
    expect(() => sources.addFile("/app/src/a.ts", "y")).toThrow(CompilerBug);
    expect(sources.fileByPath("/app/src/a.ts")).toBe(file);
    expect(sources.fileByPath("a.ts")).toBeUndefined();
  });
});

describe("Span", () => {
  test("merge covers both and treats NO_SPAN as the identity", () => {
    const { file } = setup("");
    const a = Span.of(file, 1, 3);
    const b = Span.of(file, 2, 9);
    expect(Span.merge(a, b)).toEqual({ file, start: 1, end: 9 });
    expect(Span.merge(NO_SPAN, a)).toBe(a);
    expect(Span.merge(a, NO_SPAN)).toBe(a);
    expect(Span.isNone(Span.merge(NO_SPAN, NO_SPAN))).toBe(true);
    expect(() => Span.merge(a, Span.of(idOf<FileId>(7), 0, 0))).toThrow(CompilerBug);
    expect(() => Span.of(file, 3, 2)).toThrow(CompilerBug);
  });
});

describe("codeFrame", () => {
  test("marks the span between context lines", () => {
    const { sources, at } = setup("const a = 1;\nconst b = foo();\nconst c = 2;\nconst d = 3;");
    expect(sources.codeFrame(at("foo()"))).toBe(
      ["1 | const a = 1;", "2 | const b = foo();", "  |           ^^^^^", "3 | const c = 2;"].join("\n"),
    );
    expect(sources.codeFrame(at("foo()"), { context: 0, marker: "-" })).toBe(
      ["2 | const b = foo();", "  |           -----"].join("\n"),
    );
  });

  test("an empty span and a span of a line break mark one character after the line", () => {
    const { sources, file } = setup("ab\r\ncd");
    const expected = "1 | ab\n  |   ^";
    for (const [start, end] of [[2, 2], [2, 4], [3, 4]] as const) {
      expect(sources.codeFrame(Span.of(file, start, end), { context: 0 })).toBe(expected);
    }
    expect(sources.codeFrame(Span.of(file, 6, 6), { context: 0 })).toBe("2 | cd\n  |   ^");
  });

  test("a span that includes the line break does not mark the next line", () => {
    const { sources, file } = setup("ab\ncd");
    expect(sources.codeFrame(Span.of(file, 0, 3), { context: 0 })).toBe("1 | ab\n  | ^^");
  });

  test("a multi-line span marks each line from its first non-blank character", () => {
    const { sources, at } = setup("f({\n  a,\n\n});");
    expect(sources.codeFrame(at("{\n  a,\n\n}"), { context: 0 })).toBe(
      ["1 | f({", "  |   ^", "2 |   a,", "  |   ^^", "3 |", "4 | });", "  | ^"].join("\n"),
    );
  });

  test("a long span is elided", () => {
    const text = Array.from({ length: 12 }, (_, i) => `l${i + 1}`).join("\n");
    const { sources, file } = setup(text);
    expect(sources.codeFrame(Span.of(file, 0, text.length), { context: 0 })).toBe(
      [" 1 | l1", "   | ^^", " 2 | l2", "   | ^^", " 3 | l3", "   | ^^", "...", "12 | l12", "   | ^^^"].join("\n"),
    );
  });

  test("tabs and wide characters keep the underline aligned", () => {
    const { sources, at } = setup('\tf("你好", x)');
    expect(sources.codeFrame(at("x"))).toBe('1 |     f("你好", x)\n  |               ^');
    expect(sources.codeFrame(at("你好"))).toBe('1 |     f("你好", x)\n  |        ^^^^');
  });

  test("NO_SPAN has no frame and a span outside the file is a bug", () => {
    const { sources, file } = setup("ab");
    expect(sources.codeFrame(NO_SPAN)).toBe("");
    expect(() => sources.codeFrame(Span.of(file, 0, 3))).toThrow(CompilerBug);
  });
});

describe("edge cases", () => {
  test("offsets that are not integers are a bug", () => {
    const { file } = setup("abc");
    for (const [start, end] of [[0.5, 1], [0, 1.5], [Number.NaN, 1], [0, Number.NaN], [0, Number.POSITIVE_INFINITY]] as const) {
      expect(() => Span.of(file, start, end)).toThrow(CompilerBug);
    }
  });

  test("an empty root leaves absolute paths as they are", () => {
    const sources = new SourceMap({ root: "" });
    expect(sources.displayPath(sources.addFile("/x/a.ts", ""))).toBe("/x/a.ts");
    const slash = new SourceMap({ root: "/" });
    expect(slash.displayPath(slash.addFile("/x/a.ts", ""))).toBe("x/a.ts");
  });

  test("a span of several blank lines is marked at its start", () => {
    const { sources, file } = setup("ab\n\n\ncd");
    expect(sources.codeFrame(Span.of(file, 2, 5), { context: 0 })).toBe("1 | ab\n  |   ^\n2 |\n3 |");
  });

  test("combining characters occupy no column", () => {
    const { sources, at } = setup("'e\u0301' + x");
    expect(sources.codeFrame(at("x"))).toBe("1 | 'e\u0301' + x\n  |       ^");
    expect(sources.codeFrame(at("e\u0301"))).toBe("1 | 'e\u0301' + x\n  |  ^");
  });

  test("a span of five lines is shown whole, one of six is elided", () => {
    const text = "a\nb\nc\nd\ne\nf";
    const { sources, file } = setup(text);
    expect(sources.codeFrame(Span.of(file, 0, 9), { context: 0 })).not.toContain("...");
    expect(sources.codeFrame(Span.of(file, 0, 11), { context: 0 })).toContain("3 | c\n  | ^\n...\n6 | f\n  | ^");
  });

  test("positions agree with a linear scan", () => {
    const text = "\n\r\n\ra\r\r\n\u2028b\n";
    const { sources, file } = setup(text);
    for (let offset = 0; offset <= text.length; offset++) {
      const lines = text.slice(0, offset).split(/\r\n|[\n\r\u2028\u2029]/);
      // Between CR and LF the scan sees a break that the offset has not passed yet.
      if (text[offset - 1] === "\r" && text[offset] === "\n") continue;
      expect(sources.position(file, offset)).toEqual({ line: lines.length, column: (lines.at(-1) ?? "").length + 1 });
    }
  });
});
