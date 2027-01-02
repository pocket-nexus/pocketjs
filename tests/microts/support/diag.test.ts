import { expect, test } from "bun:test";
import { CODE_RANGES, CODES, type DiagCode } from "../../../microts/compiler/support/codes.ts";
import { Diagnostics, renderDiagnostic, toJson } from "../../../microts/compiler/support/diag.ts";
import { NO_SPAN, SourceMap, Span } from "../../../microts/compiler/support/span.ts";

test("codes are sorted and lie in the range of their category", () => {
  const codes = Object.keys(CODES);
  expect(codes).toEqual([...codes].sort());
  for (const [code, { category }] of Object.entries(CODES)) {
    expect(code).toMatch(/^MT\d{4}$/);
    const [first, last] = CODE_RANGES[category];
    const n = Number(code.slice(2));
    expect(n >= first && n <= last, code).toBe(true);
  }
});

function setup() {
  const sources = new SourceMap({ root: "/app" });
  const a = sources.addFile("/app/a.ts", "type T = any;\nlet x: T;\n");
  const b = sources.addFile("/app/b.ts", "let y;\n");
  return { sources, a, b, diags: new Diagnostics() };
}

test("diagnostics are counted and sorted by file, offset and code", () => {
  const { a, b, diags } = setup();
  expect([diags.count, diags.hasErrors]).toEqual([0, false]);
  diags.warning("MT1010", Span.of(b, 0, 1), "1");
  expect(diags.hasErrors).toBe(false);
  diags.error("MT7010", Span.of(a, 5, 6), "2");
  diags.error("MT1031", Span.of(a, 5, 6), "3");
  diags.error("MT7010", Span.of(a, 0, 1), "4");
  diags.error("MT1031", Span.of(a, 5, 6), "5");
  diags.error("MT0001", NO_SPAN, "6");
  expect([diags.count, diags.errorCount, diags.hasErrors]).toEqual([6, 5, true]);
  expect(diags.all().map((d) => d.message)).toEqual(["1", "2", "3", "4", "5", "6"]);
  expect(diags.sorted().map((d) => d.message)).toEqual(["6", "4", "3", "5", "2", "1"]);
});

test("renders header, frame, labels, notes and help", () => {
  const { sources, a, diags } = setup();
  diags.error("MT1031", Span.of(a, 21, 22), "`any` has no native representation", {
    labels: [
      { span: Span.of(a, 9, 12), message: "declared here" },
      { span: NO_SPAN, message: "no location" },
    ],
    notes: ["first note", "second note"],
    help: "write the concrete type",
  });
  const [d] = diags.all();
  if (d === undefined) throw new Error("no diagnostic");
  const expected = [
    "a.ts:2:8: error[MT1031]: `any` has no native representation",
    "1 | type T = any;",
    "2 | let x: T;",
    "  |        ^",
    "3 |",
    "a.ts:1:10: declared here",
    "1 | type T = any;",
    "  |          ---",
    "2 | let x: T;",
    "no location",
    "note: first note",
    "note: second note",
    "help: write the concrete type",
  ].join("\n");
  expect(renderDiagnostic(d, sources)).toBe(expected);
  expect(renderDiagnostic(d, sources, { color: false })).toBe(expected);
  expect(renderDiagnostic(d, sources, { color: true })).toStartWith("a.ts:2:8: \x1b[1;31merror[MT1031]\x1b[0m: ");
});

test("a diagnostic without a location renders only its text", () => {
  const { sources, diags } = setup();
  diags.warning("MT0001", NO_SPAN, "no entry");
  expect(diags.all().map((d) => renderDiagnostic(d, sources))).toEqual(["warning[MT0001]: no entry"]);
});

test("toJson resolves spans and omits an absent help", () => {
  const { sources, a, diags } = setup();
  diags.error("MT1031", Span.of(a, 21, 22), "m", { labels: [{ span: NO_SPAN, message: "l" }] });
  expect(diags.all().map((d) => toJson(d, sources))).toStrictEqual([
    {
      code: "MT1031",
      severity: "error",
      message: "m",
      location: {
        path: "a.ts",
        start: { line: 2, column: 8, offset: 21 },
        end: { line: 2, column: 9, offset: 22 },
      },
      labels: [{ location: null, message: "l" }],
      notes: [],
    },
  ]);
});

test("the codes named by the design are registered", () => {
  const named: DiagCode[] = ["MT0020", "MT1010", "MT1030", "MT1035", "MT2040", "MT5090", "MT7010", "MT7020", "MT7030", "MT9000"];
  for (const code of named) expect(CODES).toHaveProperty(code);
});
