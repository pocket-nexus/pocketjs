import { parentDirectory, resolvePath } from "./paths.ts";

/**
 * The file system the compiler sees. Paths are absolute and "/"-separated. Every read of
 * the compiler goes through this interface.
 */
export interface SourceHost {
  /** The text without a byte order mark; undefined when the path is not a file. */
  readFile(path: string): string | undefined;
  fileExists(path: string): boolean;
  directoryExists(path: string): boolean;
  /** Names of the direct subdirectories, in code unit order. */
  getDirectories(path: string): string[];
  /** The path with symbolic links resolved; a path that does not exist is returned as is. */
  realpath(path: string): string;
  currentDirectory(): string;
  /** Directory of TypeScript's lib.*.d.ts files, readable through this host. */
  libDirectory(): string;
}

export interface MemoryHostOptions {
  /** Answers for every path the in-memory files do not define. */
  readonly base?: SourceHost;
  /** Default: that of `base`, else "/". Relative keys of `files` resolve against it. */
  readonly currentDirectory?: string;
  /** Default: that of `base`, else "/node_modules/typescript/lib". */
  readonly libDirectory?: string;
}

/** In-memory files, over another host when `base` is given. An in-memory file hides the one below it. */
export function memorySourceHost(
  files: Readonly<Record<string, string>>,
  options: MemoryHostOptions = {},
): SourceHost {
  const { base } = options;
  const cwd = resolvePath("/", options.currentDirectory ?? base?.currentDirectory() ?? "/");
  const lib = options.libDirectory ?? base?.libDirectory() ?? "/node_modules/typescript/lib";
  const texts = new Map<string, string>();
  const children = new Map<string, Set<string>>();

  for (const [name, text] of Object.entries(files)) {
    const path = resolvePath(cwd, name);
    texts.set(path, text);
    addAncestors(path, children);
  }

  const resolve = (path: string): string => resolvePath(cwd, path);
  return {
    readFile: (path) => texts.get(resolve(path)) ?? base?.readFile(resolve(path)),
    fileExists: (path) => texts.has(resolve(path)) || base?.fileExists(resolve(path)) === true,
    directoryExists: (path) => children.has(resolve(path)) || base?.directoryExists(resolve(path)) === true,
    getDirectories(path) {
      const directory = resolve(path);
      const names = new Set(base?.directoryExists(directory) === true ? base.getDirectories(directory) : []);
      const prefix = directory.endsWith("/") ? directory : `${directory}/`;
      for (const child of children.get(directory) ?? []) {
        if (children.has(prefix + child)) names.add(child);
      }
      return [...names].sort();
    },
    realpath(path) {
      const resolved = resolve(path);
      if (texts.has(resolved) || base === undefined) return resolved;
      return base.realpath(resolved);
    },
    currentDirectory: () => cwd,
    libDirectory: () => lib,
  };
}

/** Records each directory above `path` with the name of the entry that leads to it. */
function addAncestors(path: string, children: Map<string, Set<string>>): void {
  for (let entry = path; ; ) {
    const directory = parentDirectory(entry);
    if (directory === entry) return;
    const names = children.get(directory) ?? new Set<string>();
    children.set(directory, names);
    names.add(entry.slice(directory.endsWith("/") ? directory.length : directory.length + 1));
    entry = directory;
  }
}
