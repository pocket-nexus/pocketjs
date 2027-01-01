import ts from "typescript";
import { resolvePath } from "../driver/paths.ts";
import type { SourceHost } from "../driver/source-host.ts";
import { bug } from "../support/assert.ts";

/** A ts.CompilerHost that reads through the SourceHost. `ts.sys` is not used. */
export function createCompilerHost(host: SourceHost): ts.CompilerHost {
  const lib = host.libDirectory();
  return {
    fileExists: (path) => host.fileExists(path),
    readFile: (path) => host.readFile(path),
    directoryExists: (path) => host.directoryExists(path),
    getDirectories: (path) => host.getDirectories(path),
    realpath: (path) => host.realpath(path),
    getCurrentDirectory: () => host.currentDirectory(),
    // Case-sensitive on every platform, so a build does not depend on the file system.
    useCaseSensitiveFileNames: () => true,
    getCanonicalFileName: (name) => name,
    getNewLine: () => "\n",
    getDefaultLibLocation: () => lib,
    getDefaultLibFileName: (options) => resolvePath(lib, ts.getDefaultLibFileName(options)),
    getSourceFile(path, languageVersion) {
      const text = host.readFile(path);
      return text === undefined ? undefined : ts.createSourceFile(path, text, languageVersion, true);
    },
    writeFile(path) {
      bug(`the type-checking program tried to write ${path}`);
    },
  };
}
