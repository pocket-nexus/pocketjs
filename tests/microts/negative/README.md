# Negative programs

A file `<suite>/<name>.ts` is one program that TypeScript accepts and the compiler rejects. It is
about one construct, and its first line says in which form the construct occurs.

```ts
// The callee writes its parameter, and the argument is a new object nobody else can see.
const bump = (counter: { count: i32 }): void => {
  counter.count += 1;
};

export function case_object_literal(): void {
  bump({ count: 1 }); // @error MT7031
}
```

- The file has the format of the entry of a headless conformance case: its roots are the exported
  functions named `case_*`. The programs are compiled and not run, so they have no `@native-only`
  and no `@differs` markers.
- `// @error <code>` stands on the line where the primary span of the diagnostic starts.
  `// @error-next-line <code>` stands on the line above it. A text in quotes after the code must
  occur in the message: `// @error MT2001 "try"`. `microts/compiler/testing/diag-markers.ts`
  defines the syntax and compares the markers with the diagnostics.
- The markers of a file are all its diagnostics. An expression that uses a rejected construct has
  no diagnostic of its own: `seen.has(1)` after `const seen = new Set<i32>()` is not marked.
- TypeScript reports nothing for a file under the options the compiler forces. `with` is not in the
  suite, because TypeScript rejects it in every module.

`bun test tests/microts/negative` checks these rules.

## Place of a diagnostic

| Code | Marked line |
|---|---|
| `MT1030`, `MT1031`, `MT1033` | the variable or parameter whose type has no representation |
| `MT2001` | the keyword or the name that starts the construct: `try`, `delete`, `eval`, `function*`, `get` |
| `MT2002` | the property with the computed name |
| `MT2003` | the assignment `x /= y` |
| `MT2040` | the comparison; in a generic function, the comparison and not the call |
| `MT7010` | the closure that captures the variable |
| `MT7030` | the write, see below |
| `MT7031`, `MT7032` | the call with the argument |

## `MT7030`: writes an object with two names would show

`alias-<name>.ts` is named after the way the second name arises. The function `case_<name>` in
`conformance/core/alias-source-dead` or `conformance/core/alias-never-written` is the legal form:
one of the names is not used after the write, or nothing is written.

- When the object was stored, returned or captured, the marked line is the first write through
  either name while both are in use.
- When a local names an element or a field, the marked line is the write that replaces or removes
  the named place while the local is in use.
- A call whose callee writes the argument is the write, and so is a call of a local function that
  writes a variable it captured.
