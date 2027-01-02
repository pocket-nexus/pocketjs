# Conformance cases

A case is a directory `<suite>/<case>/` with one entry file. The harness runs the case on
the guest (the source on the stock framework, in Bun), on the MIR interpreter and as native
code, and compares the observations line by line.

```
bun microts/compiler/testing/conformance.ts [suite directory] [--case name]... [--runner guest,interp,interp-owned,native]
    [--force names]... [--force-random seed count]
```

The default suite is `core`, and the default runner is `guest`. With one runner the command prints the
observations. The exit code is 1 when a case fails or the suite has no case.

| Runner | What runs |
|---|---|
| `guest` | the source, in Bun |
| `interp` | the MIR the lowering makes (phase `built`), in the interpreter |
| `interp-owned` | the MIR the emitter gets (phase `owned`), in the interpreter, which then also checks the ownership rules |
| `native` | the generated Rust; all directories are modules of one Cargo project, built once in `.pocket-build/microts-conformance/` |

`MICROTS_TEST_JOBS` limits the number of case processes at a time (default 4).

### Forced forms

The compiler chooses a representation from what it proved about a program: an integer for a `number`, one owner for
shared state. **A forced form replaces such a choice by the one that needs no proof**, so a wrong proof shows as a
difference between two runs of one program. `microts/compiler/driver/force.ts` has the table of names, what each one
does and the stage that reads it. A name that no stage reads yet has no effect.

```
bun microts/compiler/testing/conformance.ts --runner guest,interp,native --force numbers.f64,state.scope
```

compiles each case twice, without and with the two forms. The second run is a runner of its own with the name
`interp --force numbers.f64,state.scope`, and both are compared with the guest. A second `--force` adds a second set.
`--force-random <seed> <count>` adds sets drawn from the table; the name of the runner has the drawn set.
The fuzzer (`microts/compiler/testing/fuzz/main.ts`) takes the same two options. `dump` takes one `--force`.

```
bun microts/compiler/testing/conformance.ts dump [suite directory] --phase built|owned --out <directory> [--case name]...
```

writes one `<case>.mir` per directory and lists the cases that stop before the phase, with the stage and
the message. `bun microts/compiler/driver/main.ts build <file>.mir --out <directory>` runs the remaining
stages on such a file. One program through every stage:

```
bun microts/compiler/driver/main.ts build tests/microts/conformance/core/strings/main.ts --out <directory> \
  --emit hir,hir-mono,mir-built,mir-repr,mir-owned,clones,rust
```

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
  made while the modules initialise belong to the function name `init`. In a case without a
  framework, callbacks a function leaves behind (promises, timers) do not run.
- An exception or a panic is a `trap` line, and the next function runs. The trap message is
  printed and not compared, and the probes are not read. State written before the trap stays.
  After a trap in a module initialiser no function runs. An import that does not resolve, or a
  `SyntaxError` while the modules load, fails the case instead.
- A function whose name starts with `case_trap_` traps on the guest, and no other function does.
  A case with traps has a directory `trap-<cause>`.
- A case fails when it prints more than 16 MiB or runs longer than the time limit.
- Helper modules may lie next to the entry and are imported with relative paths.
- The name of a case directory has lowercase letters, digits, `-` and `_`. Two names in a
  suite differ in more than `-` and `_`.

## Case with reactive state: one frame per function

A case uses Solid or Vue when its entry, or a module the entry reaches by relative imports, has a
value import of one of these. There is no configuration file, and a case uses one framework.

| Framework | Modules |
|---|---|
| Solid | `solid-js`, `solid-js/*`, `@pocketjs/framework/solid/*` without `std`, `@pocketjs/framework/lifecycle`, `@pocketjs/framework/components` |
| Vue | `vue`, `@pocketjs/framework/vue-vapor/*` without `std`, `input` and `animation` |

Number types and library functions of `std` select nothing. Tasks (`frames`, `after`, …) and animations
need a frame loop: when nothing else selects a framework, the path of their module does.
`HeadlessCase.framework` has the result, and it is absent for a case such as those in `core/`.

The modules load once, and then **each function is called in one frame**. The result, the probes and
the logs of a function are taken when its frame is complete.

```ts
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [count, setCount] = createSignal<i32>(0);
export let seen: i32 = 0;
export const probes = ["seen"];
createEffect(() => { seen = count(); console.log("effect", seen); });

// Two writes of one frame run the effect once, after the function returned.
export function case_two_writes(): i32 { setCount(1); setCount(2); return seen; }
// A frame without a write runs no effect.
export function case_idle(): void {}
```

```
log init "effect 0"
log case_two_writes "effect 2"
result case_two_writes 0
probe case_two_writes seen 2
result case_idle undefined
probe case_idle seen 2
```

- A further frame is a further function. A case that waits for a task, or for a callback of `onFrame`,
  declares empty functions such as `case_idle_1`.
- The text of a result is taken after the flush. A function that returns an object a reaction writes
  reports the state after the flush: return a scalar or a new object, and read the state of
  reactions through a probe or in the next function.
- A probe is a plain variable. A signal, a memo, a ref and a computed value have no canonical text.

### The frame on the guest

The guest runner bundles the case with `jsxPlugin` (`framework/compiler/jsx-plugin.ts`), as
`tools/build.ts` bundles an application: `vue` is the production Vapor build with the synchronous
flush installed, and the async functions of a module that imports a task function are tasks.

1. Start: the modules are evaluated, outside a batch. Then `resetFrameHooks()`, `resetClock()` and
   `flushLifecycleHooks()` run, which `render()` calls around the mount, and the job queue is drained.
   As in an application, `onFrame` and hook registrations made while the modules load are dropped.
2. Each function: `__advanceClock()` (1/60 s), `runFrameHooks(0, undefined, call)`, then the job
   queue is drained. `call` has the position of `handleFrame`, which delivers presses to handlers.

`runFrameHooks` is the function of the framework:

| | Solid: `framework/src/frame.ts` | Vue: `framework/src/frame-vue-vapor.ts` |
|---|---|---|
| Call | `batch(runFrame)`: `resumeModelTasks()`, the `onFrame` callbacks, the case function | the same steps without a batch |
| Flush | the end of the batch: memos, then effects, until none is queued | `flushLifecycleHooks()` starts with `flushVueUpdates()`, which calls Vue's `flushJobs`: `pre` jobs, then `post` jobs, until none is queued |
| Hooks | `flushLifecycleHooks()`: mount and cleanup hooks in a batch of their own, up to eight rounds | the same function: mount and unmount hooks, with a `flushVueUpdates()` after each round |
| Job queue | promise callbacks, each outside a batch | `nextTick` callbacks, and a second flush when they write |

**The flush of Vue is a synchronous step of the frame, not a microtask.** A `nextTick` callback runs
after it, also when `nextTick` was called before the first write of the frame.

`tests/microts/testing/conformance-frame.test.ts` runs cases in an application mounted with `render()`,
with a button press in each frame, and compares the results and logs with those of the runner.

### Exceptions in a frame

- An exception that leaves the frame is a trap of the function, also when a Solid effect throws it
  after the function returned. The job queue is not drained after it.
- After a Solid case function throws, **the effects its writes had queued never run again**: they stay
  marked as queued. After a Vue case function throws, its watchers run in the next frame. A function that
  traps after a write is the last one of its case.
- Vue catches an exception in a watcher and prints it to standard error. It is not a trap on the
  guest, so a case does not throw there. An exception in a `nextTick` callback is not observed either.

### Limits

- Solid runs each round of effects that write signals in a nested call. A chain of about 15,000 rounds
  ends with a stack overflow in Bun. A case stays below 1,000 rounds.
- The dependents of a Solid signal run in the order of its observer list. An effect that runs again
  changes that order. A case with several effects on one signal records the order in the first
  frame only, or does not depend on it.

## Values

A result or probe is a boolean, number, string, `undefined`, `null`, array, plain object or instance of a class.
`-0` prints as `0`. Object keys are sorted. A key with the value `undefined` is left out, and a key with the value
`null` is written. A key that is not an identifier is written as a JSON string.
Functions, symbols, bigints and instances of a built-in class (`Map`, `Date`, a promise) or of a
class that extends one have no text and fail the case. An `f32` prints as the double of the same value, so `f32(0.1)` is
`0.10000000149011612` in all runners. `microts/compiler/testing/canon.ts` defines the format.

An instance of a class prints as the name of the class and its own enumerable properties:
`Point{x:1,y:2}`.

- The name is the one in the declaration, also when the class has a static member `name`. An instance
  of a class without a name (`export default class { … }`) prints as an object.
- A `#` name is no property and is not printed. A field declared `private` is one and is printed.
- Methods, accessors and static members belong to the class and are not printed.
- An instance with a function in a field has no text, and a function that returns one is not exported.
- The guest bundles the modules of a reactive case. The bundler gives the second of two classes with
  one name another name, and a default-exported class without a name one. Such a case returns
  instances of classes with different names.

## Markers

The guest computes in doubles and the native code in the declared type, an array has no holes
in native code, and `!` on an absent value is a trap there. A function that depends on such a
difference carries a marker in the comment lines directly above it:

- `// @native-only` or `// @native-only: <reason>`: the guest does not call the function. State the function
  writes is not written in the guest, so later functions must not read it.
- `// @differs: <reason>`: the guest calls the function and its observations are reported.

Both leave the comparison between the interpreter and the native code in place. In `core/` the
reason ends with what the native code does: `native value <value>` or `native trap`.

Differences that need a marker:

- integer arithmetic outside the range of the type, and integer division or remainder by zero;
- `f32` arithmetic whose result is not converted with `f32()`, and an inexact `f32` in text;
- a write `xs[i] = v` beyond the length, which leaves holes on the guest. At the length it appends;
- a write `xs[i] = v` at a negative index, which sets a property that is not an element on the guest;
- the text of an instance that is stored at an object type: the guest keeps the instance, with its
  class and all its fields, and the native value is an object with the fields of the type;
- `xs[i]!` outside the array in a position where the guest goes on with `undefined`.
- a value narrowed by a type predicate or an assertion function whose body does not test what its type states.
  Native code tests the value where it gets the narrowed type and traps, the guest goes on;
- the sign of zero: an integer has one zero, and `-a`, `a * b` and `a % b` give negative zero on the guest;
- a literal at the type `f32`, such as `const a: f32 = 0.1`, or compared with an `f32`. The guest keeps the double;
- a bitwise operator on `u32` operands, whose result is a `u32`. The guest gives a signed number;
- `find`, `findIndex`, `findLast` and `findLastIndex` with a callback that shortens the array: the guest calls it
  for the removed indices with `undefined`;
- an object converted to a type with fewer properties, when its text shows them: the native value has the
  properties of the type. A spread of an instance leaves out its `private` and `protected` fields for the same reason;
- an optional property that is assigned `undefined` and then spread. Native code has one absent state for
  an optional property, so the spread keeps the earlier value, and the guest replaces it. This holds for
  `Partial<T>` too. A required property of the type `T | undefined` replaces the earlier value in both;
- one half of a surrogate pair in text: a native string is UTF-8 and has U+FFFD in its place;
- a variable that is read before its declaration ran: the guest throws, and native code reads the
  value without content of the type (`0`, `""`, `undefined`). The name of the function starts with `case_trap_`.

The elementary functions (`sin`, `exp`, …) may differ in the last digit. A case rounds their result
before it returns it.

### Case that is not forced

A case that observes what a choice costs, such as the number of records that are alive or a limit that is reached,
gives another result when the choice is replaced. A comment line before the first statement of `main.ts` exempts
the whole case:

- `// @not-forced: <reason>`: the case is compiled with no forced form.
- `// @not-forced state.scope, binary.window: <reason>`: the case is compiled with every set that has none of these names.

The marker in another place, in a block comment, in a module that `main.ts` imports, or with a letter directly
behind `@not-forced` is an error of the case.

The report then has the reason in the place of the run. The run without forced forms is compared as in every case. A
case whose result differs and that observes no cost shows a defect and takes no marker.

## Types

`corpus.typecheck.test.ts` checks every case with the options the compiler forces: `strict` and
`noUncheckedIndexedAccess`. `xs[i]` has the type `T | undefined` and is `undefined` outside the
array. `xs[i]!` states that the element exists. The two are different programs, and the corpus
has both.

Arithmetic gives the TypeScript type `number`, so TypeScript accepts operands of two numeric types
and the compiler does not. A case converts one of them, or both are of one type.

## Objects with several names

An object, array or tuple is a reference. The corpus has the programs the compiler accepts, and
`tests/microts/negative` has those it rejects.

| Directories | Program |
|---|---|
| `alias-*`, `arr-swap-objects`, `arr-remove-by-last`, `obj-parameters` | an object has a second name: a local, a parameter, another slot |
| `enum-key-assigned` | the key of a record is a variable or a field that a function assigns after the checker has narrowed it |
| `list-next-node` | code that builds a list or a tree writes the node after the one it goes on to use |
| `place-*` | a function returns its argument, or a part of an argument or of a module-level variable, and the result is written; in `place-module-constant` a module constant names a part of another one |
| `temp-receiver`, `temp-argument`, `fn-default-mutated` | the object that is written is new and has no name |
| `temp-alias` | a local names a new object, or a part of one |
| `temp-part-and-whole` | one literal or one call keeps an object and reads a part of it |
| `args-written-*`, `receiver-replaced` | a later argument writes the object, or assigns the variable, that an earlier argument or the receiver names |
| `fn-optional-mutated` | the parameter that is written can be absent |
| `mut-target-chosen` | the object that is written is chosen at run time, one place for each write |
| `fn-static-*` | a callback that is called and not stored reads and writes the variables around it |
| `fn-nested-without-end` | a recursive function wraps the callback it got in a new one |
| `fn-own-state`, `fn-own-state-stored` | a stored closure writes a variable no other code uses |

The functions of `alias-source-dead`, `alias-never-written` and `mut-target-chosen` are the legal
forms of negative programs and have their names, so a program that is added there needs one here.
`alias-across-append` has the writes that go through a local after the array around the named element
grew. `alias-kept-in-module` has the calls that keep an object and the calls that write what is kept.
A function whose result is the same when an object is copied and when it is shared shows nothing:
write through one name and read through another.

`narrow-stability` has the narrowings of fields, elements, variables and accessors that hold across the
code between the test and the use. `tests/microts/negative/core/narrowing-*` has those that do not.

## Pending cases

`<suite>/pending.json` maps the name of a case directory to the reason the compiler does not
compile it yet:

```json
{ "class-interface": "MT2004: …" }
```

- `discoverSuite` puts the reason in the `pending` field of the case. An entry without a reason or
  without a directory is a problem of the suite.
- The guest runs a pending case like any other.
- The interpreter and the native runner must fail on it. `runSuite` then reports the case as
  `pending`, and the suite can still pass. When one of them runs the case, `runSuite` reports it as
  `failed`, also when the result is right: remove the entry.

## Component case: `App.tsx` or `App.vue`

The directory has a component entry and `tape.json`. The runners report such a case as
skipped until component mounting is implemented.
