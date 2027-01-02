// What an exception of the compiler says about its cause.

/** The functions of the compiler that only throw. The place of the error is where one of them is called. */
const RAISERS: ReadonlySet<string> = new Set(["bug", "unreachable", "assert", "fail", "mismatch", "violation", "unsupported", "refuse", "laterWave", "misfit", "expected"]);

export interface Crash {
  /** The message, and the place in the compiler. */
  readonly detail: string;
  /**
   * The place in the compiler, and the rule of a verifier, which has one place for all of its
   * rules. The message has names of the program, so it does not tell one defect from another.
   */
  readonly cause?: string;
}

export function describeError(error: unknown): Crash {
  if (!(error instanceof Error)) return { detail: String(error) };
  const sites = (error.stack ?? "").split("\n").map((line) => line.trim()).filter((line) => line.startsWith("at ") && line.includes("/microts/compiler/") && !line.includes("support/assert.ts"));
  const [site] = sites;
  if (site === undefined) return { detail: error.message };
  const place = sites.find((line) => !RAISERS.has(functionIn(line))) ?? site;
  // A verifier puts the name of the rule in brackets, and lists the first broken one first.
  const rule = /\[[a-z]+(?:-[a-z0-9]+)*\]/.exec(error.message)?.[0];
  return { detail: `${error.message}\n${relative(site)}`, cause: `${rule === undefined ? "" : `${rule} `}${relative(place)}` };
}

const relative = (site: string): string => site.replace(/\(.*\/microts\/compiler\//, "(microts/compiler/");
/** `at Scope.fail (…)` is a line of a stack. */
const functionIn = (site: string): string => site.split(" ")[1]?.split(".").at(-1) ?? "";
