import { describe, expect, test } from "bun:test";
import { extractSections, fileCheck, formatFailures, parseChecks, runChecks } from "../../../microts/compiler/testing/filecheck.ts";
import type { CheckFailure, CheckResult, FileCheckOptions } from "../../../microts/compiler/testing/filecheck.ts";

/** Lines without a directive of their own are `// CHECK` directives: ":x" is "// CHECK:x". */
function check(directives: readonly string[], input: readonly string[], options?: FileCheckOptions): CheckResult {
  return fileCheck(directives.map((d) => `// CHECK${d}`).join("\n"), `${input.join("\n")}\n`, options);
}

function pass(directives: readonly string[], input: readonly string[], options?: FileCheckOptions): void {
  expect(formatFailures(check(directives, input, options))).toBe("");
}

/** "line: reason" of each failure. */
function fail(directives: readonly string[], input: readonly string[], options?: FileCheckOptions): string[] {
  return summary(check(directives, input, options));
}

function summary(result: CheckResult): string[] {
  return result.ok ? [] : result.failures.map((f) => `${f.line}: ${f.reason}`);
}

function onlyFailure(result: CheckResult): CheckFailure {
  if (result.ok) throw new Error("expected a failure");
  expect(result.failures).toHaveLength(1);
  const [failure] = result.failures;
  if (failure === undefined) throw new Error("expected a failure");
  return failure;
}

const NOT_FOUND = "expected text was not found";

describe("CHECK", () => {
  test("matches in order, several times on one line", () => {
    pass([": a", ": b", ": c"], ["a then b", "x", "c"]);
    expect(fail([": b", ": a"], ["a b"])).toEqual([`2: ${NOT_FOUND}`]);
    expect(fail([": a", ": a"], ["a"])).toEqual([`2: ${NOT_FOUND}`]);
  });

  test("text is literal", () => {
    pass([": f(x)[0].y + {z}? $1|^*\\"], ["f(x)[0].y + {z}? $1|^*\\"]);
    expect(fail([": a.c"], ["abc"])).toEqual([`1: ${NOT_FOUND}`]);
  });

  test("a run of blanks matches any run of blanks unless whitespace is strict", () => {
    pass([": let  a\t= 1"], ["  let a \t =  1"]);
    pass([": {{^}} let"], ["    let"]);
    expect(fail([": let  a"], ["let a"], { strictWhitespace: true })).toEqual([`1: ${NOT_FOUND}`]);
    pass([":   {{^}}  let  a  "], ["  let  a"], { strictWhitespace: true });
    expect(fail([": ab"], ["a b"])).toEqual([`1: ${NOT_FOUND}`]);
  });

  test("regex blocks", () => {
    pass([": %{{[0-9]+}} = call{{$}}"], ["%12 = call"]);
    pass([": {{a|b}}c", ": {{x{2}}}}"], ["bc", "xx}"]);
    pass([": {{[{]}} {{\\[\\[}}1]]"], ["{ [[1]]"]);
    expect(fail([": {{^}}b"], ["a b"])).toEqual([`1: ${NOT_FOUND}`]);
  });

  test("a match stays within one line", () => {
    expect(fail([": a{{[^x]*}}b"], ["a", "b"])).toEqual([`1: ${NOT_FOUND}`]);
    expect(fail([": a{{\\s*}}b"], ["a", "b"])).toEqual([`1: ${NOT_FOUND}`]);
  });

  test("`^` and `$` match at the ends of the line and not at the ends of the scanned text", () => {
    expect(fail([": a", ": {{^}}b"], ["ab"])).toEqual([`2: ${NOT_FOUND}`]);
    expect(fail([": foo{{$}}", "-LABEL: bar"], ["foobar"])).toEqual([`1: ${NOT_FOUND}`]);
    pass(["-NOT: a{{$}}", ": b"], ["xab"]);
    expect(fail(["-NOT: a{{$}}", ": b"], ["xa", "b"])).toEqual(["1: excluded text was found"]);
  });

  test("a match that could run into the next label ends before it", () => {
    pass([": a{{.*}}", "-LABEL: fn"], ["a\u{1F600} fn \u{1F600}"]);
  });

  test("a regex is a Unicode regex", () => {
    pass([": [{{.}}]"], ["[\u{1F600}]"]);
    expect(fail([": a", "-NOT: {{\\p{Lu}}}"], ["a B"])).toEqual(["2: excluded text was found"]);
  });

  test("line breaks may be CRLF on both sides", () => {
    expect(fileCheck("// CHECK: a{{$}}\r\n// CHECK-NEXT: b\r\n", "a\r\nb\r\n")).toEqual({ ok: true });
  });
});

describe("variables", () => {
  test("a capture is used by later directives and redefined by a new capture", () => {
    pass([": [[X:%[0-9]+]] = one", ": use [[X]]{{$}}", ": [[X:%[0-9]+]] = two", ": use [[X]]{{$}}"], [
      "%1 = one",
      "use %1",
      "%2 = two",
      "use %2",
    ]);
    expect(fail([": [[X:%[0-9]+]] = one", ": use [[X]]{{$}}"], ["%1 = one", "use %10"])).toEqual([`2: ${NOT_FOUND}`]);
  });

  test("a use in the defining pattern refers to the capture", () => {
    pass([": [[X:[a-z]+]] = [[X]]{{$}}"], ["ab = cd", "ef = ef"]);
  });

  test("a use before the capture of the same pattern has the earlier value", () => {
    const directives = [": [[X:a|b]]", ": [[X]] [[X:c|d]] [[X]]{{$}}"];
    pass(directives, ["a", "a d d"]);
    expect(fail(directives, ["a", "a d a"])).toEqual([`2: ${NOT_FOUND}`]);
  });

  test("the value is matched as text", () => {
    pass([": [[X:\\S+]] end", ": [[X]]!"], ["a.(b end", "a.(b!"]);
    expect(fail([": [[X:\\S+]] end", ": [[X]]!"], ["a.b end", "axb!"])).toEqual([`2: ${NOT_FOUND}`]);
  });
});

describe("CHECK-NEXT", () => {
  test("matches on the next line", () => {
    pass([": a", "-NEXT: b", "-NEXT: c"], ["a b", "b", "c"]);
    expect(fail([": a", "-NEXT: c"], ["a c", "b", "c"])).toEqual(["2: expected text is not on the next line"]);
    expect(fail([": a", "-NEXT: b"], ["a"])).toEqual(["2: expected text is not on the next line"]);
  });
});

describe("CHECK-SAME", () => {
  test("matches in the rest of the line", () => {
    pass([": a", "-SAME: b", "-SAME: c"], ["a b c"]);
    expect(fail([": b", "-SAME: a"], ["a b", "a"])).toEqual(["2: expected text is not on the same line"]);
  });
});

describe("CHECK-EMPTY", () => {
  test("matches an empty next line", () => {
    pass([": a", "-EMPTY:", "-EMPTY:", "-NEXT: b"], ["a", "", "", "b"]);
    expect(fail([": a", "-EMPTY:"], ["a", "b"])).toEqual(["2: the next line is not empty"]);
    expect(fail([": a", "-EMPTY:"], ["a", "  "])).toEqual(["2: the next line is not empty"]);
  });

  test("the end of the input is not an empty line", () => {
    expect(fail([": a", "-EMPTY:"], ["a"])).toEqual(["2: the next line is not empty"]);
  });
});

describe("CHECK-COUNT", () => {
  test("matches n times without overlap", () => {
    pass(["-COUNT-3: aa", ": b"], ["aaaa", "aa b"]);
    expect(fail(["-COUNT-3: aa"], ["aaaaa"])).toEqual(["1: found 2 of 3 matches"]);
    expect(fail(["-COUNT-2: b"], ["a"])).toEqual(["1: found 0 of 2 matches"]);
  });
});

describe("CHECK-NOT", () => {
  test("covers the text between the surrounding matches", () => {
    pass([": a", "-NOT: x", ": b"], ["x a", "b x"]);
    expect(fail([": a", "-NOT: x", ": b"], ["a", "x", "b"])).toEqual(["2: excluded text was found"]);
    expect(fail([": a", "-NOT: x", ": b"], ["a x b"])).toEqual(["2: excluded text was found"]);
  });

  test("covers the text before the first and after the last match", () => {
    expect(fail(["-NOT: x", ": a"], ["x", "a"])).toEqual(["1: excluded text was found"]);
    expect(fail([": a", "-NOT: x"], ["a", "b", "x"])).toEqual(["2: excluded text was found"]);
    pass(["-NOT: x"], ["a"]);
    pass(["-NOT: x"], []);
  });

  test("each directive of a run is reported", () => {
    expect(fail(["-NOT: x", "-NOT: y", "-NOT: z"], ["z x"])).toEqual([
      "1: excluded text was found",
      "3: excluded text was found",
    ]);
  });

  test("the excluded text ends before the next match", () => {
    pass([": a", "-NOT: xb", ": b"], ["a xb"]);
  });

  test("a variable has the value of its position in the check file", () => {
    const directives = [": [[R:r[0-9]]]", "-NOT: [[R]]", ": def [[R:r[0-9]]]"];
    pass(directives, ["r1", "def r2"]);
    expect(fail(directives, ["r1", "r1", "def r2"])).toEqual(["2: excluded text was found"]);
  });
});

describe("CHECK-DAG", () => {
  test("matches in any order, and the next match follows the whole group", () => {
    pass(["-DAG: a", "-DAG: b", ": c"], ["b", "a", "c"]);
    expect(fail(["-DAG: a", "-DAG: b", ": c"], ["b", "c", "a"])).toEqual([`3: ${NOT_FOUND}`]);
    expect(fail(["-DAG: a", "-DAG: b"], ["a"])).toEqual([`2: ${NOT_FOUND}`]);
  });

  test("matches do not overlap", () => {
    pass(["-DAG: a{{.}}", "-DAG: a"], ["ab", "a"]);
    const failure = onlyFailure(check(["-DAG: ab", "-DAG: a"], ["ab"]));
    expect(failure.message).toContain("another directive of the group took the match at input line 1:");
  });

  test("captures are visible to later directives of the group", () => {
    pass(["-DAG: [[X:v[0-9]]] = 1", "-DAG: use [[X]]"], ["use v2", "use v1", "v1 = 1"]);
  });

  test("a CHECK-NOT splits groups", () => {
    pass(["-DAG: a", "-DAG: b", "-NOT: x", "-DAG: c", "-DAG: d"], ["b", "a", "d", "c x"]);
    expect(fail(["-DAG: a", "-NOT: x", "-DAG: c", "-DAG: d"], ["a", "x", "d", "c"])).toEqual(["2: excluded text was found"]);
    expect(fail(["-DAG: a", "-NOT: x", "-DAG: b"], ["b", "a"])).toEqual([`3: ${NOT_FOUND}`]);
  });
});

describe("CHECK-LABEL", () => {
  const input = ["fn a {", "  one", "}", "fn b {", "  two", "}"];

  test("directives match between their labels", () => {
    pass(["-LABEL: fn a", "-NEXT: one", "-LABEL: fn b", "-NEXT: two"], input);
    expect(fail(["-LABEL: fn a", ": two", "-LABEL: fn b"], input)).toEqual([`2: ${NOT_FOUND}`]);
  });

  test("a failure ends its block and not the run", () => {
    expect(fail(["-LABEL: fn a", ": x", ": y", "-LABEL: fn b", ": z"], input)).toEqual([
      `2: ${NOT_FOUND}`,
      `5: ${NOT_FOUND}`,
    ]);
  });

  test("a CHECK-NOT before a label ends at the label", () => {
    pass(["-LABEL: fn a", "-NOT: two", "-LABEL: fn b"], input);
    expect(fail(["-LABEL: fn a", "-NOT: one", "-LABEL: fn b"], input)).toEqual(["2: excluded text was found"]);
  });

  test("CHECK-NEXT after a label looks below the label, and not past the next one", () => {
    pass(["-LABEL: fn b", "-NEXT: two"], input);
    expect(fail(["-LABEL: fn b", "-NEXT: {"], input)).toEqual(["2: expected text is not on the next line"]);
    expect(fail(["-LABEL: fn a", "-NEXT: x", "-LABEL: fn b"], ["fn a", "fn b", "x"])).toEqual([
      "2: expected text is not on the next line",
    ]);
  });

  test("a CHECK-NOT covers the rest of the label line and the start of the next one", () => {
    expect(fail(["-LABEL: fn a", "-NOT: {", "-LABEL: fn b"], ["fn a {", "fn b"])).toEqual(["2: excluded text was found"]);
    expect(fail(["-LABEL: fn a", "-NOT: pub", "-LABEL: fn b"], ["fn a", "pub fn b"])).toEqual(["2: excluded text was found"]);
    pass(["-LABEL: fn a", "-NOT: fn", "-LABEL: fn b"], ["fn a", "fn b"]);
  });

  test("a directive does not use the text of the next label", () => {
    expect(fail([": fn b", "-LABEL: fn b"], ["fn b"])).toEqual([`1: ${NOT_FOUND}`]);
  });

  test("a missing label ends the run", () => {
    expect(fail(["-LABEL: fn a", ": x", "-LABEL: fn c", ": y"], input)).toEqual([`3: ${NOT_FOUND}`]);
  });

  test("a variable defined in a failed block is reported where it is used", () => {
    expect(fail(["-LABEL: fn a", ": [[X:t.*]]", "-LABEL: fn b", ": [[X]]"], input)).toEqual([
      `2: ${NOT_FOUND}`,
      "4: variable X has no value: its definition did not match",
    ]);
  });
});

describe("parsing", () => {
  function errors(source: string, options?: FileCheckOptions): string[] {
    return parseChecks(source, options).errors.map((e) => `${e.line}: ${e.reason}`);
  }

  test("directives follow a comment marker anywhere in a line", () => {
    const source = "const a = 1; // CHECK: a\n# CHECK-NEXT: b\n//CHECK-NOT:c\n// see CHECK: d\n// CHECKED: e\nCHECK: f";
    const { directives, errors } = parseChecks(source);
    expect(errors).toEqual([]);
    expect(directives.map((d) => [d.kind, d.name, d.line])).toEqual([
      ["check", "CHECK", 1],
      ["next", "CHECK-NEXT", 2],
      ["not", "CHECK-NOT", 3],
    ]);
  });

  test("only the selected prefixes take part", () => {
    const source = "// CHECK: a\n// OWNED-NEXT: b\n// BUILT: c";
    expect(fileCheck(source, "a\nb", { prefixes: ["CHECK", "OWNED"] })).toEqual({ ok: true });
    expect(summary(fileCheck(source, "a", { prefixes: ["BUILT"] }))).toEqual([`3: ${NOT_FOUND}`]);
  });

  test("a prefix that extends another one", () => {
    const source = "// CHECK: a\n// CHECK-HIR: b\n// CHECK-HIR-NEXT: c";
    expect(errors(source)).toEqual(["2: unknown directive CHECK-HIR", "3: unknown directive CHECK-HIR-NEXT"]);
    expect(fileCheck(source, "a", { otherPrefixes: ["CHECK-HIR"] })).toEqual({ ok: true });
    expect(fileCheck(source, "b\nc", { prefixes: ["CHECK-HIR"] })).toEqual({ ok: true });
  });

  test("malformed directives", () => {
    const cases: [string, string][] = [
      [" a", "expected ':' after CHECK"],
      ["-NEXT a", "expected ':' after CHECK-NEXT"],
      ["-NXET: a", "unknown directive CHECK-NXET"],
      ["-COUNT: a", "unknown directive CHECK-COUNT"],
      [":", "CHECK has an empty pattern"],
      ["-EMPTY: a", "CHECK-EMPTY takes no pattern"],
      ["-COUNT-0: a", "CHECK-COUNT-0 needs a positive count"],
      ["-COUNT-x: a", "CHECK-COUNT-x needs a positive count"],
      ["-COUNT-0x2: a", "CHECK-COUNT-0x2 needs a positive count"],
      ["-COUNT-1e1: a", "CHECK-COUNT-1e1 needs a positive count"],
      ["_NOT: a", "unknown directive CHECK_NOT"],
      ["_COUNT_2: a", "unknown directive CHECK_COUNT_2"],
      ["-NEXT: a", "CHECK-NEXT needs a preceding directive that matches text"],
      ["-SAME: a", "CHECK-SAME needs a preceding directive that matches text"],
      ["-EMPTY:", "CHECK-EMPTY needs a preceding directive that matches text"],
      ["-LABEL: [[X:a]]", "CHECK-LABEL cannot define or use a variable"],
      [": [[X]]", "variable X is not defined"],
      [": [[X:a]] [[X:b]]", "variable X is defined twice"],
      [": [[1]]", "expected a variable name after '[['; literal brackets are written {{\\[\\[}}"],
      [": {{a", "'{{' is not closed by '}}'; escape an unpaired bracket in a regex"],
      [": [[X:a]", "'[[' is not closed by ']]'; escape an unpaired bracket in a regex"],
      [": {{}}", "empty regex in '{{'"],
      [": {{(a)\\1}}", "numbered backreferences are not supported; capture a variable instead"],
      [": {{(?<X>a)}}", "named groups are not supported; capture a variable instead"],
      ["-NOT: {{[[:digit:]]+}}", "POSIX character classes are not supported; use \\d, \\s, \\w or \\p{...}"],
      [": [[X:[^[:space:]]+]]", "POSIX character classes are not supported; use \\d, \\s, \\w or \\p{...}"],
    ];
    for (const [directive, reason] of cases) expect(errors(`\n// CHECK${directive}`)).toEqual([`2: ${reason}`]);
    for (const regex of ["(a", "a)(b", "*", "\\q"]) expect(errors(`// CHECK: {{${regex}}}`)[0]).toStartWith("1: Invalid regular expression");
  });

  test("a capture in a CHECK-NOT is not defined after it", () => {
    expect(errors("// CHECK-NOT: [[X:a]][[X]]\n// CHECK: [[X]]")).toEqual(["2: variable X is not defined"]);
  });

  test("errors are failures of the run, and nothing is matched", () => {
    const checks = parseChecks("// CHECK: missing\n// CHECK-FOO: a", { path: "case.ts" });
    const failure = onlyFailure(runChecks(checks, "input"));
    expect(failure.message).toBe("case.ts:2: unknown directive CHECK-FOO\n  // CHECK-FOO: a");
  });

  test("lookaround is not a named group", () => {
    pass([": {{(?<=a)b(?!c)}}", ": {{(?<!a)b}}"], ["abc ab", "b"]);
  });

  test("only spaces and tabs are trimmed from a pattern", () => {
    expect(fail([": a\u00a0"], ["a"])).toEqual([`1: ${NOT_FOUND}`]);
  });

  test("a directive in a block comment is an error, prose is not", () => {
    for (const comment of ["/* CHECK-NOT: a */", "{/** CHECK-NOT: a */}", "<!-- CHECK-NOT: a -->"]) {
      expect(errors(`// CHECK: b\n${comment}`)).toEqual([
        "2: CHECK-NOT is in a block comment; directives are read from // and # comments",
      ]);
    }
    expect(errors("// CHECK: b\n/* CHECK the value, CHECKED: twice */")).toEqual([]);
  });

  test("every selected prefix has to be used", () => {
    expect(errors("// CHECK: a", { prefixes: ["CHECK", "OWNED"] })).toEqual(["0: no directive with prefix OWNED"]);
    expect(errors("// CHECK: a", { prefixes: [] })).toEqual(["0: no prefix is selected"]);
  });

  test("an empty input fails unless it is allowed", () => {
    expect(summary(fileCheck("// CHECK-NOT: a", ""))).toEqual(["0: the input is empty"]);
    expect(fileCheck("// CHECK-NOT: a", "", { allowEmptyInput: true })).toEqual({ ok: true });
  });

  test("a file without directives fails", () => {
    expect(errors("const a = 1;", { prefixes: ["A", "B"] })).toEqual(["0: no directive with prefix A or B"]);
  });
});

describe("failure messages", () => {
  test("name the directive, the pattern, the scan start and the closest line", () => {
    const source = "\n// CHECK: [[X:%[0-9]+]] = load\n// CHECK: store [[X]], {{.*}}cell";
    const input = "fn main\n    %7  = load a\n    nothing\n    store %8, the cell\n    return\n";
    expect(onlyFailure(fileCheck(source, input, { path: "case.ts" }))).toEqual({
      directive: "CHECK",
      line: 3,
      reason: NOT_FOUND,
      message: `case.ts:3: CHECK: expected text was not found
  pattern: store [[X]], {{.*}}cell
  with X = %7
  scanning started at input line 2:
    2 |     %7  = load a
      |               ^
  closest input line 4:
    4 |     store %8, the cell`,
    });
  });

  test("no closest line when nothing is similar", () => {
    expect(onlyFailure(check([": abc"], ["xyz"])).message).toBe(
      "check line 1: CHECK: expected text was not found\n  pattern: abc\n  scanning started at input line 1:\n    1 | xyz\n      | ^",
    );
  });

  test("the next line, and a match further down", () => {
    expect(onlyFailure(check([": a", "-NEXT: c"], ["a", "b", "c"])).message).toBe(
      `check line 2: CHECK-NEXT: expected text is not on the next line
  pattern: c
  scanning started at input line 1:
    1 | a
      |  ^
  next input line 2:
    2 | b
      | ^
  the pattern matches outside the scanned text, at input line 3:
    3 | c
      | ^`,
    );
  });

  test("a match before the scan start", () => {
    const { message } = onlyFailure(check([": b", ": a"], ["a", "b"]));
    expect(message).toContain("the pattern matches outside the scanned text, at input line 1:\n    1 | a");
  });

  test("the excluded text", () => {
    expect(onlyFailure(check([": a", "-NOT: x"], ["a", "\t x"])).message).toBe(
      `check line 2: CHECK-NOT: excluded text was found
  pattern: x
  scanning started at input line 1:
    1 | a
      |  ^
  found at input line 2:
    2 |   x
      |   ^`,
    );
  });

  test("the end of the input", () => {
    expect(onlyFailure(check([": a", "-NEXT: b"], ["a"])).message).toContain("next input line: end of input");
    expect(onlyFailure(fileCheck("// CHECK: a", "", { allowEmptyInput: true })).message).toContain("scanning started at input line: end of input");
  });
});

describe("extractSections", () => {
  test("splits at separators and keeps line numbers", () => {
    expect(extractSections("// intro\n// --- main.ts\na\nb\n# --- lib/x y.ts \nc")).toEqual({
      preamble: "// intro\n",
      sections: [
        { name: "main.ts", text: "a\nb\n", line: 3 },
        { name: "lib/x y.ts", text: "c", line: 6 },
      ],
    });
  });

  test("a source without separators is all preamble", () => {
    expect(extractSections("a\n// ---\n  // --- b\n")).toEqual({ preamble: "a\n// ---\n  // --- b\n", sections: [] });
  });

  test("empty sections", () => {
    expect(extractSections("// --- a\n// --- b").sections).toEqual([
      { name: "a", text: "", line: 2 },
      { name: "b", text: "", line: 3 },
    ]);
  });

  test("a repeated name is an error", () => {
    expect(() => extractSections("// --- a\n// --- a\n")).toThrow("line 2: section a is defined twice");
  });
});
