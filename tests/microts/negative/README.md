# Negative programs

A file `<suite>/<name>.ts` is one program that TypeScript accepts and the compiler rejects. It is
about one construct, and its first line says in which form the construct occurs.

```ts
// The function writes its parameter, and the argument is one of two objects.
const bump = (target: Box): void => {
  target.count += 1;
};

const run = (first: boolean): i32[] => {
  const a: Box = { count: 1 };
  const b: Box = { count: 2 };
  bump(first ? a : b); // @error MT7031
  return [a.count, b.count];
};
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
| `MT1032` | the expression `a && b` whose value has two types |
| `MT2001` | the keyword or the name that starts the construct: `try`, `delete`, `eval`, `function*`, `get`; the call of `toString` with a radix; the use of a variable that another clause of a `switch` declares |
| `MT2002` | the property with the computed name |
| `MT2003` | the assignment `x /= y` |
| `MT2012` | the shift whose constant count is the width of its type or more |
| `MT2004` | the class instance, where it becomes a value of the interface with methods |
| `MT2040` | the comparison, or the call of `includes` or `indexOf`; in a generic function, the comparison and not the call of the function |
| `MT7010` | the first write of the variable after the capture, see below |
| `MT7030` | the write, see below |
| `MT7031` | the argument, receiver or assignment target that can name two objects |
| `MT7032` | the write through either name; for a parameter, the call with the argument |

## `MT7010`: a stored closure and other code use a variable that is assigned

There is one diagnostic for each variable, however many closures capture it. When only the closures
assign the variable, the marked line is the first assignment in them. A call of a local function that
assigns the variable is the write.

## `MT7030`: writes an object with two names would show

`alias-<name>.ts` is named after the way the second name arises. The function `case_<name>` in
`conformance/core/alias-source-dead` or `conformance/core/alias-never-written` is the legal form:
one of the names is not used after the write, or nothing is written.

An object that leaves its place before the place is read again has one name, so these are legal and in
`conformance/core/alias-after-replacement` and `alias-moved-slots`: a local that is written after its
element was replaced or removed, a swap, and the last element in the slot of a removed one.
`push` and a write at the length move no element, so a local that names an element stays in use across
them (`conformance/core/alias-across-append`).

- When the object was stored, returned or captured, the marked line is the first write through
  either name while both are in use.
- `fill` stores its object at every position. The marked line is the first write through an element,
  or through the name the object had before.
- A function that gives its optional parameter a value and returns it returns the object of the
  argument or a new one. Where the argument can be present, its result is a second name.
- An argument with some members of a union is a new value of the type with fewer members. A call
  whose callee writes that value is the write.
- When a local names an element or a field, the marked line is the write that replaces or removes
  the named place, or moves the elements of the array around it (`unshift`, `shift`, `splice`, `sort`,
  `reverse`, …), while the local is in use.
- A local that is initialised with one of two objects, or a variable that gets another object, does
  not name a place. The marked line is the write through it. The same holds for the result of a
  function that returns one of two objects, with and without a name for the result.
- A parameter that the function writes is not assigned, except with `??=`. The marked line is the
  assignment.
- When a function keeps its argument in the module, or returns an object that it keeps there, and a
  function that is called while the caller uses its name writes what the module keeps, the marked line
  is the call that keeps the object. A call after the last use of the name is legal
  (`conformance/core/alias-kept-in-module`). When a method keeps the argument in its instance, the
  marked line is the call that writes the instance.
- A call whose callee writes the argument is the write, and so is a call of a local function that
  writes a variable it captured, and a call of a closure that writes its own variable.

## `MT7031`: a write with two possible targets

`target-<name>.ts` writes `c ? a : b`, `a ?? b` or `a || b`, where the operands are objects that have
a name. The function `case_<name>` in `conformance/core/mut-target-chosen` is the legal form: a
branch for each object, or one array with a chosen index. An argument that is a new object is legal
(`conformance/core/temp-argument`), and so is a condition whose operands are all new objects.

## `MT7032`: an object with names of two types

A local or a parameter of a type with fewer properties is a second name of the object. The program
may read both, and it may write one of them after the last use of the other. The generic form
`<T extends Named>(thing: T)` keeps the type of the argument and is legal
(`conformance/core/generic-parameter-mutation`).
