// Preprocessor conditional scope checker for C host sources.
// Flags file-scope identifiers declared inside an #ifdef/#if branch and referenced outside it.

export interface ScopeFinding {
  name: string;
  line: number;
  declaredAt: number[];
  declarationConditions: string[];
  usageConditions: string[];
}

export function stripCommentsAndStrings(c: string): string {
  let out = "";
  for (let i = 0; i < c.length; ) {
    const d = c.slice(i, i + 2);
    if (d === "/*") {
      const f = c.indexOf("*/", i + 2);
      const end = f < 0 ? c.length : f + 2;
      out += c.slice(i, end).replace(/[^\n]/g, " ");
      i = end;
    } else if (d === "//") {
      const f = c.indexOf("\n", i);
      const end = f < 0 ? c.length : f;
      out += " ".repeat(end - i);
      i = end;
    } else if (c[i] === '"' || c[i] === "'") {
      const q = c[i]!;
      let j = i + 1;
      while (j < c.length && c[j] !== q && c[j] !== "\n") j += c[j] === "\\" ? 2 : 1;
      out += q + " ".repeat(Math.max(0, j - i - 1)) + (c[j] === q ? q : "");
      i = c[j] === q ? j + 1 : j;
    } else {
      out += c[i];
      i += 1;
    }
  }
  return out;
}

export interface ConditionLine {
  n: number;
  text: string;
  stack: string[];
}

export function linesWithCondition(source: string): ConditionLine[] {
  const lines = stripCommentsAndStrings(source.replace(/\r\n/g, "\n")).split("\n");
  const stack: string[] = [];
  const out: ConditionLine[] = [];
  const negate = (c: string) => (c.startsWith("!") ? c.slice(1) : `!${c}`);
  lines.forEach((t, idx) => {
    const m = /^\s*#\s*(ifdef|ifndef|if|elif|else|endif)\b\s*(.*)$/.exec(t);
    if (m) {
      const [, dir, rest] = m;
      const expr = rest!.trim();
      if (dir === "ifdef") stack.push(expr);
      else if (dir === "ifndef") stack.push(`!${expr}`);
      else if (dir === "if") stack.push(`if:${expr}`);
      else if (dir === "else" && stack.length) stack.push(negate(stack.pop()!));
      else if (dir === "elif" && stack.length) {
        stack.pop();
        stack.push(`if:${expr}`);
      } else if (dir === "endif") stack.pop();
    } else {
      out.push({ n: idx + 1, text: t, stack: [...stack] });
    }
  });
  return out;
}

export function checkCScope(source: string): ScopeFinding[] {
  const lines = linesWithCondition(source);
  const decls = new Map<string, { line: number; stack: string[] }[]>();
  let depth = 0;

  for (const l of lines) {
    if (depth === 0) {
      const m = /^\s*(?:static\s+)?(?:const\s+)?[A-Za-z_][A-Za-z0-9_*\s]*\b(g_[A-Za-z0-9_]+)\s*(?:\[[^\]]*\]\s*)?(?:=|;)/.exec(l.text);
      if (m) {
        const name = m[1]!;
        const list = decls.get(name) ?? [];
        list.push({ line: l.n, stack: l.stack });
        decls.set(name, list);
      }
    }
    for (const ch of l.text) {
      if (ch === "{") depth++;
      else if (ch === "}" && depth > 0) depth--;
    }
  }

  const findings: ScopeFinding[] = [];
  const covers = (declStack: string[], useStack: string[]) =>
    declStack.every((c) => useStack.includes(c));

  for (const l of lines) {
    for (const m of l.text.matchAll(/\b(g_[A-Za-z0-9_]+)\b/g)) {
      const name = m[1]!;
      const ds = decls.get(name);
      if (!ds) continue;
      if (!ds.some((d) => covers(d.stack, l.stack))) {
        findings.push({
          name,
          line: l.n,
          declaredAt: ds.map((d) => d.line),
          declarationConditions: ds[0]!.stack,
          usageConditions: l.stack,
        });
      }
    }
  }
  return findings;
}
