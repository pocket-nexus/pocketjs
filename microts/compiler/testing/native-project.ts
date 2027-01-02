// The Cargo project that runs the generated Rust of a suite: one module per case and a
// `main` that runs the case named by its first argument.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { assert } from "../support/assert.ts";

/**
 * The generated code of one case. The expressions are placed in functions at the end of
 * `rustModule`, so they resolve names as the module does, private items included. These
 * bindings are in scope:
 *
 *   host: &mut Host            in `setup` and `call`; `host.log(&str)` is the log command, and
 *                              `*host`, a copy that reports to the same place, is a `microts::Host`
 *   state: &mut <type of setup>   in `call`
 *   state: &<type of setup>       in `probes[].read`
 */
export interface NativeCaseUnit {
  /** The case name. */
  readonly name: string;
  /**
   * The text of one Rust module; it may refer to the runtime crate as `microts`. A warning
   * of rustc in it is an error unless the module allows the lint.
   */
  readonly rustModule: string;
  /** Files the module includes: an absolute path, and the path relative to the directory of the module. */
  readonly files?: readonly { readonly source: string; readonly target: string }[];
  /** Runs the module initialisers and evaluates to the module state. Default: `()`. */
  readonly setup?: string;
  /** In call order. */
  readonly entries: readonly NativeEntry[];
  /** Read after each entry that returned. */
  readonly probes?: readonly NativeProbe[];
}

export interface NativeEntry {
  readonly fn: string;
  /** An expression of a type that implements `microts::canon::Canon`. It is borrowed. */
  readonly call: string;
}

export interface NativeProbe {
  readonly name: string;
  /** An expression as in `call`, such as the place `state.items`. */
  readonly read: string;
}

/** The stack a case may use, counted from the start of its thread. A recursion that needs more stops. */
export const CASE_STACK_BYTES = 64 * 1024;
/**
 * What is left of the stack where a recursion stops: for the calls below the last check in
 * an unoptimised build, and for the unwinding.
 */
const STACK_ROOM_BYTES = 64 * 1024;

/** The most a case may print. The parent process keeps the output in memory. */
export const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/** The second argument of the executable that has it write the allocations of each function to the error output. */
export const COUNT_ALLOCATIONS = "--allocations";

export interface ProjectOptions {
  /** Cargo package name. */
  readonly packageName: string;
  /** Absolute path of the project directory; the generated files in it are replaced. */
  readonly directory: string;
  /** Absolute path of the `microts-next` crate. */
  readonly runtimeCrate: string;
  /** Cargo.lock that gives the versions of the dependencies on the first build. */
  readonly seedLock?: string;
}

/** Writes the project. Files whose text is unchanged keep their modification time. */
export function writeProject(units: readonly NativeCaseUnit[], options: ProjectOptions): void {
  const source = join(options.directory, "src");
  mkdirSync(source, { recursive: true });
  const files = new Map<string, string | Uint8Array>([
    ["main.rs", mainFile(units)],
    ["harness.rs", HARNESS],
  ]);
  const modules = new Set<string>();
  for (const unit of units) {
    const name = `${moduleName(unit.name)}.rs`;
    assert(!modules.has(name), `two cases of the suite map to the Rust module ${name}`);
    modules.add(name);
    const file = moduleFile(unit);
    files.set(file, caseFile(unit));
    for (const { source: from, target } of unit.files ?? []) files.set(join(dirname(file), target), readFileSync(from));
  }
  const entries = new Set(Array.from(files.keys(), (file) => file.split("/")[0]));
  for (const file of readdirSync(source)) if (!entries.has(file)) rmSync(join(source, file), { recursive: true });
  for (const [file, text] of files) writeIfChanged(join(source, file), text);
  writeIfChanged(join(options.directory, "Cargo.toml"), manifest(options));
  const lock = join(options.directory, "Cargo.lock");
  const seed = options.seedLock === undefined ? undefined : readIfPresent(options.seedLock);
  if (seed !== undefined && readIfPresent(lock) === undefined) writeFileSync(lock, seed);
}

/** The file of a case's module, relative to `src/`. One that includes files has a directory for them. */
export function moduleFile({ name, files = [] }: Pick<NativeCaseUnit, "name" | "files">): string {
  return files.length === 0 ? `${moduleName(name)}.rs` : `${moduleName(name)}/mod.rs`;
}

/** The prefix keeps a case name that is a Rust keyword valid. */
function moduleName(caseName: string): string {
  return `case_${caseName.replaceAll("-", "_")}`;
}

function manifest({ packageName, runtimeCrate }: ProjectOptions): string {
  return `[package]
name = ${tomlString(packageName)}
version = "0.0.0"
edition = "2024"
publish = false

# The project lies inside the repository's workspace and is not a member of it.
[workspace]

[dependencies]
microts-next = { path = ${tomlString(runtimeCrate)}, features = ["canon"] }

# Overflow checks stay on: an arithmetic operation that is not emitted as wrapping traps.
[profile.dev]
debug = false
overflow-checks = true
`;
}

function mainFile(units: readonly NativeCaseUnit[]): string {
  const modules = units.map(({ name }) => `mod ${moduleName(name)};\n`).join("");
  const arms = units.map(({ name }) => `        ${rustString(name)} => ${moduleName(name)}::conformance_run(&mut reporter),\n`).join("");
  return `#![allow(warnings)]

mod harness;
${modules}
fn main() {
    // A panic is reported as an observation.
    std::panic::set_hook(Box::new(|_| {}));
    let name = std::env::args().nth(1).unwrap_or_default();
    // A panic of the thread itself, such as one in the release of the state, ends the process.
    if harness::on_stated_stack(move || run(&name)).is_err() {
        std::process::exit(101);
    }
}

fn run(name: &str) {
    let mut reporter = harness::Reporter::new();
    match name {
${arms}        _ => {
            eprintln!("unknown case {name:?}");
            std::process::exit(2);
        }
    }
}
`;
}

function caseFile({ rustModule, setup = "()", entries, probes = [] }: NativeCaseUnit): string {
  // `&(…)` borrows a place; a block would move out of it. What the value borrows lives to the end of the `match`.
  const calls = entries.map(({ fn, call }) => {
    const name = rustString(fn);
    const reads = probes.map((probe) => `        reporter.probe(${name}, ${rustString(probe.name)}, &(${probe.read}));\n`);
    return `    if reporter.call(${name}, |host| {
        let state = &mut state;
        match &(${call}) {
            value => {
                crate::harness::returned(${name});
                microts::canon::to_string(value)
            }
        }
    }) {
        let state = &state;
${reads.join("")}    }
`;
  });
  return `#![deny(warnings)]
${rustModule.trimEnd()}

#[allow(warnings)]
pub(crate) fn conformance_run(reporter: &mut crate::harness::Reporter) {
    let Some(mut state) = reporter.init(|host| { ${setup} }) else {
        return;
    };
${calls.join("")}}
`;
}

const HARNESS = `//! Runs the functions of a case and prints one observation per line.

use microts::canon::{Canon, to_string};
use std::alloc::{GlobalAlloc, Layout, System};
use std::io::Write;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};

static PRINTED: AtomicUsize = AtomicUsize::new(0);
/// The function that is running, which a log line names.
static RUNNING: Mutex<&'static str> = Mutex::new("init");
static RANDOM: AtomicU32 = AtomicU32::new(1);

/// The allocations since the start of the function that is running. An allocation that grows counts as one.
static ALLOCATIONS: AtomicUsize = AtomicUsize::new(0);

struct Counting;

#[global_allocator]
static ALLOCATOR: Counting = Counting;

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        ALLOCATIONS.fetch_add(1, Ordering::Relaxed);
        unsafe { System.alloc(layout) }
    }
    unsafe fn realloc(&self, at: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        ALLOCATIONS.fetch_add(1, Ordering::Relaxed);
        unsafe { System.realloc(at, layout, size) }
    }
    unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
        unsafe { System.dealloc(at, layout) }
    }
}

/// Called with the result of a function: prints its allocations where the command line asks for them.
pub fn returned(name: &str) {
    let count = ALLOCATIONS.load(Ordering::Relaxed);
    if std::env::args().nth(2).as_deref() == Some("${COUNT_ALLOCATIONS}") {
        eprintln!("{name} {count}");
    }
}

fn running() -> &'static str {
    *RUNNING.lock().unwrap_or_else(|error| error.into_inner())
}

/// Prints one observation of the function \`name\`.
fn line(name: &str, line: &str) {
    if PRINTED.fetch_add(line.len() + 1, Ordering::Relaxed) + line.len() >= ${MAX_OUTPUT_BYTES} {
        eprintln!("more than ${MAX_OUTPUT_BYTES} bytes of observations, in {name}");
        std::process::exit(1);
    }
    let mut stdout = std::io::stdout().lock();
    // A closed pipe means the parent process is gone; there is nobody to report to.
    let _ = writeln!(stdout, "{line}");
    let _ = stdout.flush();
}

/// Runs a case on a thread whose stack has a stated size, with the floor of that stack.
pub fn on_stated_stack(run: impl FnOnce() + Send + 'static) -> std::thread::Result<()> {
    std::thread::Builder::new()
        .stack_size(${CASE_STACK_BYTES + STACK_ROOM_BYTES})
        .spawn(|| {
            microts::stack::set_floor(microts::stack::here() - ${CASE_STACK_BYTES});
            run();
        })
        .expect("a thread for the case")
        .join()
}

/// The host commands of generated code. Every copy reports for the function that is running.
#[derive(Clone, Copy)]
pub struct Host;

impl Host {
    pub fn log(&mut self, message: &str) {
        let name = running();
        line(name, &format!("log {name} {}", to_string(message)));
    }
}

/// The random numbers are the same in every run, and the clock stands still.
impl microts::Host for Host {
    fn log(&mut self, message: &str) {
        Host::log(self, message);
    }
    fn random(&mut self) -> f64 {
        let state = RANDOM.load(Ordering::Relaxed).wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        RANDOM.store(state, Ordering::Relaxed);
        f64::from(state) / 4_294_967_296.0
    }
    fn now(&self) -> f64 {
        0.0
    }
}

pub struct Reporter {
    host: Host,
}

impl Reporter {
    pub fn new() -> Self {
        Reporter { host: Host }
    }

    /// The module state, or \`None\` when a module initialiser panicked.
    pub fn init<S>(&mut self, setup: impl FnOnce(&mut Host) -> S) -> Option<S> {
        self.guarded("init", setup)
    }

    /// Runs a case function, which yields the canonical text of its result. Returns whether
    /// it returned. State written before a panic stays written, as in the guest.
    pub fn call(&mut self, name: &'static str, run: impl FnOnce(&mut Host) -> String) -> bool {
        match self.guarded(name, run) {
            Some(result) => {
                line(name, &format!("result {name} {result}"));
                true
            }
            None => false,
        }
    }

    pub fn probe<T: Canon + ?Sized>(&mut self, name: &str, probe: &str, value: &T) {
        line(name, &format!("probe {name} {probe} {}", to_string(value)));
    }

    fn guarded<R>(&mut self, name: &'static str, run: impl FnOnce(&mut Host) -> R) -> Option<R> {
        *RUNNING.lock().unwrap_or_else(|error| error.into_inner()) = name;
        ALLOCATIONS.store(0, Ordering::Relaxed);
        match catch_unwind(AssertUnwindSafe(|| run(&mut self.host))) {
            Ok(value) => Some(value),
            Err(payload) => {
                microts::trap::caught();
                let message = payload
                    .downcast_ref::<String>()
                    .map(String::as_str)
                    .or_else(|| payload.downcast_ref::<&str>().copied())
                    .unwrap_or("panic");
                line(name, &format!("trap {name} {}", to_string(message)));
                None
            }
        }
    }
}
`;

function rustString(text: string): string {
  let out = "";
  for (const char of text) {
    if (char === '"' || char === "\\") out += `\\${char}`;
    else if (char < " ") out += `\\u{${char.charCodeAt(0).toString(16)}}`;
    else out += char;
  }
  return `"${out}"`;
}

/** The escapes of a JSON string are a subset of those of a TOML basic string. */
function tomlString(text: string): string {
  return JSON.stringify(text);
}

function readIfPresent(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

function writeIfChanged(path: string, content: string | Uint8Array): void {
  const isSame = typeof content === "string" ? readIfPresent(path) === content : existsSync(path) && readFileSync(path).equals(content);
  if (isSame) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}
