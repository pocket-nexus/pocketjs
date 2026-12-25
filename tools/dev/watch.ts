// The input watcher behind `pocket dev` (tools/dev/preview.ts).
//
// A compile reports the files it read (compileApplication's
// `dependencies`, the depfile's list): application modules and resources,
// the host config modules, the host contract and the compiler's sources. The
// watcher listens on the directories holding them,
// non-recursively, so an editor's save-by-rename keeps reporting and a
// project's node_modules is never walked. A directory in the list stands for
// a file that did not exist at compile time (BuildInputs.optional) or for the
// files module resolution looks for; a new or removed entry there that a
// compile can read counts as a change.
//
// Directory events are only a hint. Each one, after a short debounce, compares
// the stamps (mtime and size, or a directory's input entry names) of the
// inputs with the stamps taken before the last compile, so editor swap files,
// a type check's scratch directory, notes, logs and build output start no
// rebuild.

import { existsSync, readdirSync, statSync, watch, type Dirent, type FSWatcher } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

/** Entry names that are never compile inputs: dotfiles and editor scratch. */
export function ignoredName(name: string): boolean {
  return name.startsWith(".") || name.startsWith("#") || name.endsWith("~") || name.includes("___jb_");
}

/** Names of files a compile can read: modules, JSON, Vue components,
 *  images, fonts, sound, and package manager manifests and lock files. */
export const INPUT_FILE = /\.(?:[cm]?[jt]sx?|json5?|vue|png|svg|jpe?g|gif|webp|bmp|ttf|otf|woff2?|bdf|pcf|fnt|wav|ogg|mp3|bin|lockb?|ya?ml|toml)$/i;

/** Subdirectories a directory input's stamp leaves out: build output. */
const OUTPUT_DIRECTORIES = new Set(["dist", "target"]);

/** Whether an entry of a directory input can change a compile: a
 *  subdirectory other than build output, a symbolic link, or an input file. */
function inputEntry(entry: Dirent): boolean {
  if (ignoredName(entry.name)) return false;
  if (entry.isDirectory()) return !OUTPUT_DIRECTORIES.has(entry.name);
  return entry.isSymbolicLink() || INPUT_FILE.test(entry.name);
}

/** A file's mtime and size, the sorted names of a directory's input entries,
 *  or "missing". */
export function stamp(path: string): string {
  try {
    const info = statSync(path);
    if (info.isDirectory()) return `dir:${readdirSync(path, { withFileTypes: true }).filter(inputEntry).map(entry => entry.name).sort().join("/")}`;
    return `${info.mtimeMs}:${info.size}`;
  } catch {
    return "missing";
  }
}

export type Stamps = ReadonlyMap<string, string>;

export function stamps(paths: Iterable<string>): Map<string, string> {
  const result = new Map<string, string>();
  for (const path of paths) result.set(path, stamp(path));
  return result;
}

/** The inputs whose stamp differs from `baseline`; a path absent from the
 *  baseline counts as changed. */
export function changedInputs(paths: Iterable<string>, baseline: Stamps): string[] {
  const changed: string[] = [];
  for (const path of paths) if (baseline.get(path) !== stamp(path)) changed.push(path);
  return changed;
}

/** The directories to watch for a dependency list: each file's directory,
 *  each listed directory, and for a path that no longer exists, its nearest
 *  existing ancestor. */
export function inputDirectories(dependencies: Iterable<string>): string[] {
  const directories = new Set<string>();
  for (const path of dependencies) {
    let directory = false;
    try { directory = statSync(path).isDirectory(); } catch { /* removed since the compile */ }
    let watched = directory ? path : dirname(path);
    while (!existsSync(watched) && dirname(watched) !== watched) watched = dirname(watched);
    directories.add(watched);
  }
  return [...directories].sort();
}

const SKIPPED_DIRECTORIES = new Set(["node_modules", "dist", "target"]);

/** The directories of a project tree, for a compile that failed before it
 *  reported its inputs. Skips dot directories, node_modules, dist, target and
 *  `exclude`; stops after `limit` directories. */
export function projectDirectories(root: string, exclude: readonly string[] = [], limit = 512): string[] {
  const excluded = exclude.map(path => resolve(path));
  const result: string[] = [];
  const queue = [resolve(root)];
  while (queue.length && result.length < limit) {
    const directory = queue.shift()!;
    if (excluded.some(path => directory === path || directory.startsWith(path + sep))) continue;
    result.push(directory);
    let entries;
    try { entries = readdirSync(directory, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory() || ignoredName(entry.name) || SKIPPED_DIRECTORIES.has(entry.name)) continue;
      queue.push(join(directory, entry.name));
    }
  }
  return result.sort();
}

export interface DirectoryWatcher {
  /** Watch exactly these directories; returns how many are watched. */
  set(directories: Iterable<string>): number;
  close(): void;
}

/** The identity a watch is bound to: on Linux an inotify watch follows the
 *  inode, so a directory removed and created again needs a new watch. */
function identity(directory: string): string | null {
  try { const info = statSync(directory); return `${info.dev}:${info.ino}`; } catch { return null; }
}

/** Non-recursive watchers on a changing set of directories. `onEvent`
 *  receives the paths events name, batched: after `debounceMs` without an
 *  event, and at the latest `maxWaitMs` after the first event of a batch. */
export function watchDirectories(onEvent: (paths: string[]) => void, debounceMs = 60, maxWaitMs = 300): DirectoryWatcher {
  const watchers = new Map<string, { watcher: FSWatcher; identity: string | null }>();
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let batchStarted = 0;
  let closed = false;
  const flush = () => {
    timer = undefined;
    if (closed || pending.size === 0) return;
    const paths = [...pending];
    pending.clear();
    onEvent(paths);
  };
  const drop = (directory: string) => {
    watchers.get(directory)?.watcher.close();
    watchers.delete(directory);
  };
  const add = (directory: string) => {
    try {
      const watcher = watch(directory, { persistent: true }, (_event, name) => {
        if (closed) return;
        const file = name ? String(name) : "";
        if (file && ignoredName(file.split(/[\\/]/).pop()!)) return;
        pending.add(file ? join(directory, file) : directory);
        const now = Date.now();
        if (timer) clearTimeout(timer);
        else batchStarted = now;
        timer = setTimeout(flush, Math.max(0, Math.min(debounceMs, batchStarted + maxWaitMs - now)));
      });
      watcher.on("error", () => { if (watchers.get(directory)?.watcher === watcher) drop(directory); });
      watchers.set(directory, { watcher, identity: identity(directory) });
    } catch {
      // A directory removed since the compile: the next compile lists its replacement.
    }
  };
  return {
    set(directories) {
      if (closed) return 0;
      const wanted = new Set([...directories].map(path => resolve(path)));
      for (const [directory, entry] of watchers) {
        if (!wanted.has(directory) || entry.identity !== identity(directory)) drop(directory);
      }
      for (const directory of wanted) if (!watchers.has(directory)) add(directory);
      return watchers.size;
    },
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      for (const directory of [...watchers.keys()]) drop(directory);
    },
  };
}
