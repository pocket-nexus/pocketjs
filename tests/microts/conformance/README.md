# Conformance cases

A case is a directory `<suite>/<case>/` with one entry file. The harness runs the case on
the guest (the source on the stock framework, in Bun), on the MIR interpreter and as native
code, and compares the observations line by line.

```
bun microts/compiler/testing/conformance.ts tests/microts/conformance/core [--case name]... [--runner guest]
```

With one runner the command prints the observations. The exit code is 1 when a case fails
or the suite has no case.

## Headless case: `main.ts`

```ts
import type { i32 } from "@pocketjs/framework/solid/std";

export let count: i32 = 0;
export const probes = ["count"];

export function case_increment(): i32 {
  count += 1;
  console.log("count is", count);
  return count * 2;
}
```

```
log case_increment "count is 1"
result case_increment 2
probe case_increment count 1
```

- The harness calls every exported function named `case_*` once, in source order, in one
  process per case. Module state carries over from one function to the next.
- A case function has no parameters and no overloads, is synchronous, and is exported by its
  name where it is declared. The entry has no `export *`.
- `probes` is an array literal with the names of exported variables. Each is read after
  every function that returned.
- `console.log` converts each argument with `String()` and joins them with a space. Logs
  made while the modules initialise belong to the function name `init`. Callbacks a function
  leaves behind (promises, timers) do not run.
- An exception or a panic is a `trap` line, and the next function runs. The trap message is
  printed and not compared. After a trap in a module initialiser no function runs. An import
  that does not resolve, or a `SyntaxError` while the modules load, fails the case instead.
- A case fails when it prints more than 16 MiB or runs longer than the time limit.
- Helper modules may lie next to the entry and are imported with relative paths.
- The name of a case directory has lowercase letters, digits, `-` and `_`. Two names in a
  suite differ in more than `-` and `_`.

## Values

A result or probe is a boolean, number, string, `undefined`, array or plain object.
`-0` prints as `0`. Object keys are sorted, and keys with the value `undefined` are left out.
A key has no quotes or escapes, so one with a control character or a lone surrogate has no text.
`null`, functions, symbols, bigints and class instances (`Map`, `Date`, a promise) have no
text and fail the case. An `f32` prints with the digits of a double in the guest and of a
single in native code, so a function that returns one such as `f32(0.1)` needs a marker, and
one that returns `f32(0.5)` does not. `microts/compiler/testing/canon.ts` defines the format.

## Markers

The guest computes in doubles and the native code in the declared type. A function that
depends on the difference carries a marker in the comment lines directly above it:

- `// @native-only` or `// @native-only: <reason>`: the guest does not call the function. State the function
  writes is not written in the guest, so later functions must not read it.
- `// @differs: <reason>`: the guest calls the function and its observations are reported.

Both leave the comparison between the interpreter and the native code in place.

## Component case: `App.tsx` or `App.vue`

The directory has a component entry and `tape.json`. The runners report such a case as
skipped until component mounting is implemented.
