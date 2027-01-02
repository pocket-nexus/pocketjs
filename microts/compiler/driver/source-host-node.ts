// The only compiler module that imports node:fs. A browser bundle does not include it.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, type Stats } from "node:fs";
import { createRequire } from "node:module";
import { parentDirectory, resolvePath, toPosix } from "./paths.ts";
import type { SourceHost } from "./source-host.ts";

export function nodeSourceHost(): SourceHost {
  const cwd = resolvePath("/", process.cwd());
  let lib: string | undefined;

  const isDirectory = (path: string): boolean => statOf(path)?.isDirectory() === true;
  const isFile = (path: string): boolean => statOf(path)?.isFile() === true;

  return {
    readFile: (path) => (isFile(path) ? withoutByteOrderMark(readFileSync(path, "utf8")) : undefined),
    fileExists: isFile,
    directoryExists: isDirectory,
    getDirectories(path) {
      if (!isDirectory(path)) return [];
      const root = path.endsWith("/") ? path : `${path}/`;
      // A linked directory is a directory entry of type "symbolic link", so each entry is stat'ed.
      return readdirSync(path)
        .filter((name) => isDirectory(root + name))
        .sort();
    },
    realpath: (path) => (existsSync(path) ? toPosix(realpathSync(path)) : path),
    currentDirectory: () => cwd,
    // typescript's main module is lib/typescript.js, beside the lib.*.d.ts files.
    libDirectory: () =>
      (lib ??= parentDirectory(toPosix(createRequire(import.meta.url).resolve("typescript")))),
  };
}

/**
 * Module resolution probes paths built from specifiers: below a file (ENOTDIR), too long,
 * or through a link cycle. A path that cannot be examined does not exist for the compiler.
 */
function statOf(path: string): Stats | undefined {
  try {
    return statSync(path, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

function withoutByteOrderMark(text: string): string {
  return text.startsWith("\uFEFF") ? text.slice(1) : text;
}
