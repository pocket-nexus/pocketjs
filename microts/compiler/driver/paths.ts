// Absolute "/"-separated paths, the form TypeScript uses in file names. This module has
// no dependency on a platform path library, so it also runs in the browser.

export function toPosix(path: string): string {
  return path.replaceAll("\\", "/");
}

/** Length of the root prefix: "/" or "C:/"; 0 for a relative path. */
function rootLength(path: string): number {
  if (path.startsWith("/")) return 1;
  return path.length >= 3 && path[1] === ":" && path[2] === "/" ? 3 : 0;
}

export function isAbsolutePath(path: string): boolean {
  return rootLength(toPosix(path)) > 0;
}

/** Resolves `path` against the absolute directory `base` and removes "." and ".." segments. */
export function resolvePath(base: string, path: string): string {
  const posix = toPosix(path);
  const full = rootLength(posix) > 0 ? posix : `${toPosix(base)}/${posix}`;
  const root = full.slice(0, rootLength(full));
  const segments: string[] = [];
  for (const segment of full.slice(root.length).split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return root + segments.join("/");
}

/** The parent directory. The root is its own parent. */
export function parentDirectory(path: string): string {
  const slash = path.lastIndexOf("/");
  const root = rootLength(path);
  return slash < root ? path.slice(0, root) : path.slice(0, slash);
}

/** Whether `path` is `directory` or lies below it. Both are resolved paths. */
export function isWithin(directory: string, path: string): boolean {
  return path === directory || path.startsWith(directory.endsWith("/") ? directory : `${directory}/`);
}

/** The extension of the last segment including its dot, or "". */
export function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot);
}
