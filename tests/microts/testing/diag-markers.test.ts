import { describe, expect, test } from "bun:test";
import { Diagnostics } from "../../../microts/compiler/support/diag.ts";
import { NO_SPAN, SourceMap, Span } from "../../../microts/compiler/support/span.ts";
import { compareDiagnostics, parseMarkers } from "../../../microts/compiler/testing/diag-markers.ts";
import type { DiagComparison } from "../../../microts/compiler/testing/diag-markers.ts";

describe("parseMarkers", () => {
  test("severity, code, line and message", () => {
    const text = [
      "let a; // @error MT1031",
      'let b; // @warning MT1010 "say \\"hi\\""',
      "// @error-next-line MT1032",
      "let c;",
      "// @warning-next-line MT2040",
    ].join("\r\n");
    expect(parseMarkers(text)).toEqual([
      { severity: "error", code: "MT1031", line: 1, markerLine: 1 },
      { severity: "warning", code: "MT1010", line: 2, message: 'say "hi"', markerLine: 2 },
      { severity: "error", code: "MT1032", line: 4, markerLine: 3 },
      { severity: "warning", code: "MT2040", line: 6, markerLine: 5 },
    ]);
  });

  test("several markers on one line, with or without their own comment marker", () => {
    const codes = (text: string): string[] => parseMarkers(text).map((e) => `${e.severity} ${e.code} ${e.message ?? "-"}`);
    const expected = ["error MT1031 x", "warning MT1010 -"];
    expect(codes('f(); // @error MT1031 "x" // @warning MT1010')).toEqual(expected);
    expect(codes('f(); // @error MT1031 "x" @warning MT1010  ')).toEqual(expected);
  });

  test("block comments and template comments", () => {
    const text = '{/* @error MT5090 */}\n<a/> <!-- @error MT5090 "b" --> <b/>';
    expect(parseMarkers(text).map((e) => [e.line, e.message])).toEqual([
      [1, undefined],
      [2, "b"],
    ]);
  });

  test("each comment of a line may hold markers", () => {
    const codes = (text: string): string[] => parseMarkers(text).map((e) => `${e.severity} ${e.code} ${e.line}`);
    const expected = ["error MT1031 1", "warning MT1010 1"];
    expect(codes("{/* @error MT1031 */} f(); // @warning MT1010")).toEqual(expected);
    expect(codes("<a/> <!-- @error MT1031 --> <b/> <!-- @warning MT1010 -->")).toEqual(expected);
    expect(codes("/** @error MT1031 *//* @warning MT1010 */")).toEqual(expected);
    expect(() => parseMarkers("/* @error MT1031 */ f(); // @error MT8999")).toThrow("MT8999 is not a registered");
  });

  test("other text is not a marker", () => {
    expect(parseMarkers('// an @error MT1031\n<img @error="f">\n// @ts-expect-error\n')).toEqual([]);
  });

  test("malformed markers throw with their line", () => {
    expect(() => parseMarkers("\n// @error")).toThrow("line 2: malformed diagnostic marker: @error");
    expect(() => parseMarkers("// @error MT1031 not quoted")).toThrow("line 1: malformed diagnostic marker: not quoted");
    expect(() => parseMarkers("// @errors MT1031")).toThrow("line 1: unknown diagnostic marker @errors");
    expect(() => parseMarkers("// @error MT8999")).toThrow("line 1: MT8999 is not a registered diagnostic code");
  });
});

describe("compareDiagnostics", () => {
  /** Reports come from `report`, which gets a function that gives the span of a text in the source. */
  function compare(text: string, report: (d: Diagnostics, at: (needle: string) => Span) => void): DiagComparison {
    const sources = new SourceMap({ root: "/app" });
    const file = sources.addFile("/app/case.ts", text);
    const diagnostics = new Diagnostics();
    report(diagnostics, (needle) => Span.of(file, text.indexOf(needle), text.indexOf(needle) + needle.length));
    return compareDiagnostics(parseMarkers(text), diagnostics.all(), sources, file);
  }

  test("equal sets in any order", () => {
    const result = compare('let a; // @error MT1031 "no native"\n// @error-next-line MT1032\nlet b; // @warning MT1010', (d, at) => {
      d.warning("MT1010", at("let b"), "w");
      d.error("MT1032", at("let b"), "u");
      d.error("MT1031", at("let a"), "`any` has no native representation");
    });
    expect(result).toEqual({ ok: true, missing: [], unexpected: [], report: "" });
  });

  test("a missing diagnostic", () => {
    const result = compare('let a;\nlet b; // @error MT1031 "any"', () => {});
    expect(result.ok).toBe(false);
    expect(result.missing.map((e) => e.line)).toEqual([2]);
    expect(result.report).toBe(
      'missing diagnostic:\n  case.ts:2: error[MT1031] with "any" in its message\n' +
        '  2 | let b; // @error MT1031 "any"\n    | ^',
    );
  });

  test("an unexpected diagnostic", () => {
    const result = compare("let a;", (d, at) => d.error("MT1031", at("a"), "no"));
    expect(result.ok).toBe(false);
    expect(result.unexpected.map((d) => d.code)).toEqual(["MT1031"]);
    expect(result.report).toBe("unexpected diagnostic:\n  case.ts:1:5: error[MT1031]: no\n  1 | let a;\n    |     ^");
  });

  test("severity, code, line and message must agree", () => {
    const text = 'let a; // @error MT1031 "any"\nlet b;';
    const mismatches: ((d: Diagnostics, at: (needle: string) => Span) => void)[] = [
      (d, at) => d.warning("MT1031", at("let a"), "any"),
      (d, at) => d.error("MT1032", at("let a"), "any"),
      (d, at) => d.error("MT1031", at("let b"), "any"),
      (d, at) => d.error("MT1031", at("let a"), "unknown"),
      (d) => d.error("MT1031", NO_SPAN, "any"),
    ];
    for (const mismatch of mismatches) {
      const { ok, missing, unexpected } = compare(text, mismatch);
      expect([ok, missing.length, unexpected.length]).toEqual([false, 1, 1]);
    }
  });

  test("a diagnostic in another file is unexpected", () => {
    const sources = new SourceMap();
    const file = sources.addFile("a.ts", "x // @error MT1031");
    const other = sources.addFile("b.ts", "x");
    const diagnostics = new Diagnostics();
    diagnostics.error("MT1031", Span.of(other, 0, 1), "m");
    const result = compareDiagnostics(parseMarkers("x // @error MT1031"), diagnostics.all(), sources, file);
    expect([result.missing.length, result.unexpected.length]).toEqual([1, 1]);
  });

  test("one diagnostic object listed twice needs two markers", () => {
    const sources = new SourceMap();
    const text = "x // @error MT1031";
    const file = sources.addFile("a.ts", text);
    const diagnostics = new Diagnostics();
    diagnostics.error("MT1031", Span.of(file, 0, 1), "m");
    const twice = [...diagnostics.all(), ...diagnostics.all()];
    expect(compareDiagnostics(parseMarkers(text), twice, sources, file).unexpected).toHaveLength(1);
  });

  test("two diagnostics with one code on one line need two markers", () => {
    const twice = (d: Diagnostics, at: (needle: string) => Span): void => {
      d.error("MT1031", at("a"), "first");
      d.error("MT1031", at("b"), "second");
    };
    expect(compare("a b // @error MT1031", twice).unexpected.map((d) => d.message)).toEqual(["second"]);
    expect(compare("a b // @error MT1031 @error MT1031", twice).ok).toBe(true);
    // The marker without a message leaves "first" to the marker that names it.
    expect(compare('a b // @error MT1031 @error MT1031 "first"', twice).ok).toBe(true);
  });
});
