// TAPI (.tbd) stub parser for resolving symbols by Mach-O architecture (v1-v4).

export interface TbdDocument {
  readonly version: 1 | 2 | 3 | 4;
  readonly installName: string;
  readonly archs: readonly string[];
  readonly exportsByArch: ReadonlyMap<string, ReadonlySet<string>>;
  readonly reexportsByArch: ReadonlyMap<string, readonly string[]>;
  readonly archsOnlyInExports: readonly string[];
}

export const KNOWN_ARCHS: ReadonlySet<string> = new Set([
  "armv6", "armv7", "armv7s", "armv7k", "armv7m", "armv7em", "arm64", "arm64e", "arm64_32", "i386", "x86_64", "x86_64h",
]);

function docTag(line: string): 1 | 2 | 3 | 4 | null {
  const t = line.trim();
  if (t === "---") return 1;
  if (t === "--- !tapi-tbd-v2") return 2;
  if (t === "--- !tapi-tbd-v3") return 3;
  if (t === "--- !tapi-tbd") return 4;
  return null;
}

function unquote(s: string): string {
  const t = s.trim();
  if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
    return t.slice(1, -1);
  }
  return t;
}

function parseFlowList(raw: string): string[] {
  const inner = raw.trim().replace(/^\[/, "").replace(/\]$/, "").trim();
  if (!inner) return [];
  return inner.split(",").map((item) => unquote(item)).filter(Boolean);
}

export function parseTbd(text: string): TbdDocument[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const docs: TbdDocument[] = [];
  let i = 0;

  while (i < lines.length) {
    const tag = docTag(lines[i]!);
    if (!tag) {
      i++;
      continue;
    }
    i++;
    let installName = "";
    let archs: string[] = [];
    const exportsByArch = new Map<string, Set<string>>();
    const reexportsByArch = new Map<string, string[]>();
    const extraArchs = new Set<string>();
    let currentArchs: string[] = [];
    let inExports = false;

    const addSymbol = (archList: string[], sym: string) => {
      for (const a of archList) {
        if (!archs.includes(a) && KNOWN_ARCHS.has(a)) {
          extraArchs.add(a);
          continue;
        }
        let set = exportsByArch.get(a);
        if (!set) {
          set = new Set<string>();
          exportsByArch.set(a, set);
        }
        set.add(sym);
      }
    };

    const addReexport = (archList: string[], target: string) => {
      for (const a of archList) {
        let list = reexportsByArch.get(a);
        if (!list) {
          list = [];
          reexportsByArch.set(a, list);
        }
        list.push(target);
      }
    };

    const collectFlow = (startVal: string): string[] => {
      let buf = startVal.trim();
      while (buf.startsWith("[") && !buf.endsWith("]") && i + 1 < lines.length) {
        i++;
        buf += " " + lines[i]!.trim();
      }
      return parseFlowList(buf);
    };

    while (i < lines.length) {
      const line = lines[i]!;
      const trimmed = line.trim();
      if (trimmed === "..." || docTag(line)) {
        if (trimmed === "...") i++;
        break;
      }
      if (!trimmed || trimmed.startsWith("#")) {
        i++;
        continue;
      }
      if (/^exports\s*:/.test(trimmed)) {
        inExports = true;
        i++;
        continue;
      }
      const mInstall = /^install-name\s*:\s*(.+)$/.exec(trimmed);
      if (mInstall) {
        installName = unquote(mInstall[1]!);
        i++;
        continue;
      }
      const mArchs = /^(?:- )?(?:archs|targets)\s*:\s*(.+)$/.exec(trimmed);
      if (mArchs) {
        const list = collectFlow(mArchs[1]!).map((x) => x.replace(/-ios$/, ""));
        if (inExports) currentArchs = list;
        else archs = list;
        i++;
        continue;
      }
      const mSyms = /^(symbols|objc-classes|weak-def-symbols|thread-local-symbols|re-exports)\s*:\s*(.+)$/.exec(trimmed);
      if (mSyms && inExports) {
        const kind = mSyms[1]!;
        const items = collectFlow(mSyms[2]!);
        const targets = currentArchs.length ? currentArchs : archs;
        for (const item of items) {
          if (kind === "re-exports") addReexport(targets, item);
          else if (kind === "objc-classes") addSymbol(targets, `_OBJC_CLASS_$_${item.replace(/^_/, "")}`);
          else addSymbol(targets, item);
        }
        i++;
        continue;
      }
      i++;
    }

    if (installName) {
      docs.push({
        version: tag,
        installName,
        archs,
        exportsByArch,
        reexportsByArch,
        archsOnlyInExports: [...extraArchs].sort(),
      });
    }
  }
  return docs;
}

export function resolveSymbols(
  symbols: readonly string[],
  linkedLibs: readonly string[],
  docs: readonly TbdDocument[],
  arch = "armv7"
): Map<string, string | null> {
  const byName = new Map<string, TbdDocument>();
  for (const d of docs) byName.set(d.installName, d);

  const queue = [...linkedLibs];
  const visited = new Set<string>();
  const exportMap = new Map<string, string>();

  while (queue.length) {
    const lib = queue.shift()!;
    if (visited.has(lib)) continue;
    visited.add(lib);
    const d = byName.get(lib);
    if (!d) continue;
    const syms = d.exportsByArch.get(arch);
    if (syms) {
      for (const s of syms) {
        if (!exportMap.has(s)) exportMap.set(s, lib);
      }
    }
    for (const r of d.reexportsByArch.get(arch) ?? []) queue.push(r);
  }

  const out = new Map<string, string | null>();
  for (const s of symbols) out.set(s, exportMap.get(s) ?? null);
  return out;
}

export function missingReexports(linkedLibs: readonly string[], docs: readonly TbdDocument[], arch = "armv7"): string[] {
  const byName = new Map<string, TbdDocument>();
  for (const d of docs) byName.set(d.installName, d);
  const missing = new Set<string>();
  const visited = new Set<string>();
  const queue = [...linkedLibs];
  while (queue.length) {
    const lib = queue.shift()!;
    if (visited.has(lib)) continue;
    visited.add(lib);
    const d = byName.get(lib);
    if (!d) continue;
    for (const r of d.reexportsByArch.get(arch) ?? []) {
      if (!byName.has(r)) missing.add(r);
      else queue.push(r);
    }
  }
  return [...missing].sort();
}
