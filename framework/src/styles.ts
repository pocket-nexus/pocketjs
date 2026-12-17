// class-string → styleId map.
//
// The build-time Tailwind-subset compiler (framework/compiler/tailwind.ts) assigns a
// styleId to every class LITERAL it finds in the source AST and emits
// styles.generated.ts, whose table the app registers here (index.ts wires
// this module into the renderer via setStyleResolver — no hard dependency on
// the generated file from library code).
//
// Normalization: trim + collapse internal whitespace. The compiler registers
// the literal VERBATIM (post-normalization) — token order is NOT canonicalized
// away, because 'a b' and 'b a' are the same style only if the compiler said
// so. We do, however, register a token-SORTED alias for each literal so that
// 'a b' resolves the id registered for 'b a' (and vice versa); verbatim
// registrations always win over aliases.

const verbatim = new Map<string, number>();
/** The token-sorted aliases, built by the first lookup that no verbatim key
 *  answers. Until then `unaliased` holds the registered tables in order. */
let sortedAlias: Map<string, number> | undefined;
const unaliased: Record<string, number>[] = [];

/** Printable ASCII tokens separated by single spaces: `normalize` returns such
 *  a string as it is, so the scan spares it the trim and the regex. */
function isNormalized(cls: string): boolean {
  let space = true; // a space here would lead the string or follow another
  for (let i = 0; i < cls.length; i++) {
    const code = cls.charCodeAt(i);
    if (code === 32) {
      if (space) return false;
      space = true;
    } else if (code < 33 || code > 126) {
      return false;
    } else {
      space = false;
    }
  }
  return !space || cls.length === 0;
}

/** trim + collapse runs of whitespace to single spaces. */
function normalize(cls: string): string {
  return isNormalized(cls) ? cls : cls.trim().replace(/\s+/g, " ");
}

function sortTokens(normalized: string): string {
  return normalized.split(" ").sort().join(" ");
}

/** sortedAlias value marking an AMBIGUOUS token multiset: two order-sensitive
 *  literals (e.g. "p-2 px-4" vs "px-4 p-2", last-wins) share the multiset but
 *  map to different records — resolving either arbitrarily would be silently
 *  wrong, so the alias is poisoned and only verbatim lookups succeed. */
const ALIAS_AMBIGUOUS = -1;

function addAliases(aliases: Map<string, number>, table: Record<string, number>): void {
  for (const key of Object.keys(table)) {
    const id = table[key]!;
    const sorted = sortTokens(normalize(key));
    const prev = aliases.get(sorted);
    aliases.set(sorted, prev !== undefined && prev !== id ? ALIAS_AMBIGUOUS : id);
  }
}

/** Register a class-literal → styleId table (styles.generated.ts STYLE_IDS). */
export function registerStyles(table: Record<string, number>): void {
  for (const key of Object.keys(table)) verbatim.set(normalize(key), table[key]!);
  if (sortedAlias) addAliases(sortedAlias, table);
  else unaliased.push(table);
}

/** styleId for a class string, or undefined if the compiler never saw it
 *  (or the reordering is ambiguous between order-sensitive literals). */
export function resolveStyle(cls: string): number | undefined {
  // Every key is normalized, so a string that is a key needs no normalizing.
  let hit = verbatim.get(cls);
  if (hit !== undefined) return hit;
  const norm = normalize(cls);
  if (norm !== cls) {
    hit = verbatim.get(norm);
    if (hit !== undefined) return hit;
  }
  if (!sortedAlias) {
    sortedAlias = new Map();
    for (let i = 0; i < unaliased.length; i++) addAliases(sortedAlias, unaliased[i]!);
    unaliased.length = 0;
  }
  const alias = sortedAlias.get(sortTokens(norm));
  return alias === ALIAS_AMBIGUOUS ? undefined : alias;
}

/** Number of registered class literals (diagnostics/tests). */
export function styleCount(): number {
  return verbatim.size;
}

/** Drop every registration (tests). */
export function resetStyles(): void {
  verbatim.clear();
  sortedAlias = undefined;
  unaliased.length = 0;
}
