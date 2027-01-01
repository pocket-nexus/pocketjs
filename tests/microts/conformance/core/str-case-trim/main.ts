export function case_upper(): string[] {
  return ["pocket".toUpperCase(), "Mixed 42!".toUpperCase(), "".toUpperCase()];
}

export function case_lower(): string[] {
  return ["POCKET".toLowerCase(), "Mixed 42!".toLowerCase()];
}

export function case_upper_non_ascii(): string[] {
  return ["éàü".toUpperCase(), "straße".toUpperCase(), "привет".toUpperCase(), "掌😀".toUpperCase()];
}

export function case_lower_non_ascii(): string[] {
  return ["ÉÀÜ".toLowerCase(), "ΣΑΣ".toLowerCase(), "ПРИВЕТ".toLowerCase()];
}

export function case_trim(): string[] {
  return ["  a b  ".trim(), "\t\nx\r\n".trim(), "none".trim(), "   ".trim()];
}

export function case_trim_start_end(): string[] {
  return ["  ab  ".trimStart(), "  ab  ".trimEnd(), "ab".trimStart(), "  ".trimEnd()];
}

export function case_trim_unicode_spaces(): string[] {
  return ["\u00a0a\u3000".trim(), "\ufeffb\u2028".trim(), "\u200bc".trim()];
}

export function case_capitalize(): string[] {
  const capitalize = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
  return "the qUICK éclair".split(" ").map(capitalize);
}

export function case_compare_ignoring_case(): boolean {
  return "Start".toLowerCase() === "START".toLowerCase();
}
