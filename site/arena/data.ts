// The frameworks section's measurements, from the AX333 benchmark
// (github.com/pocket-nexus/ax333, main at a6f286b, results generated
// 2026-12-03T06:59:45Z, after the translate grading fix in ax333#6):
//   checks, tokens  site/public/assets/ax333-data.json: `checksPassed` and
//                   `avgTokensPerTask` per framework and model. Each model
//                   builds the same four apps (Clear, Pocket Linear, Lody,
//                   AFFiNE Edgeless), graded by 69 checks.
//   psp             site/public/index.html, the PSP stress table: a dynamic
//                   list on PPSSPPHeadless at 333 MHz, unminified, no model
//                   involved. `null` is a cold eval that timed out.
// Octane has a PSP row but no AX333 run, so it appears only in the runtime bars.

export interface Model {
  id: "frontier" | "deepseek";
  name: string;
}

export const MODELS: readonly Model[] = [
  { id: "frontier", name: "Gemini 4 Neon High" },
  { id: "deepseek", name: "DeepSeek V4.1 Flash" },
];

export const CHECKS_TOTAL = 69;
/** One frame at 60 fps. */
export const BUDGET_MS = 16.67;

export interface Run {
  checks: number;
  /** Mean tokens per app, input (cached and uncached) plus output. */
  tokens: number;
}

export interface Contender {
  id: string;
  name: string;
  /** Work per frame in the PSP stress test, ms; null when it never booted. */
  psp: number | null;
  /** Bundle size in the PSP stress test, KB. */
  bundleKb?: number;
  note?: string;
  /** Hand-written native calls: the floor every framework is measured against. */
  baseline?: boolean;
  runs?: Record<Model["id"], Run>;
}

export const CONTENDERS: readonly Contender[] = [
  { id: "solid", name: "SolidJS", note: "Default", psp: 6.78, bundleKb: 188,
    runs: { frontier: { checks: 69, tokens: 3_577_364 }, deepseek: { checks: 54, tokens: 13_583_859 } } },
  { id: "vue", name: "Vue Vapor", psp: 7.2, bundleKb: 352,
    runs: { frontier: { checks: 67, tokens: 4_035_295 }, deepseek: { checks: 56, tokens: 18_210_356 } } },
  { id: "svelte", name: "Svelte 5", psp: 7.25, bundleKb: 326,
    runs: { frontier: { checks: 61, tokens: 4_144_082 }, deepseek: { checks: 55, tokens: 12_856_810 } } },
  { id: "react", name: "React 19", psp: 29.3, bundleKb: 588,
    runs: { frontier: { checks: 67, tokens: 2_982_857 }, deepseek: { checks: 64, tokens: 12_312_942 } } },
  { id: "effect", name: "Effect UI", psp: 26.79, bundleKb: 1368,
    runs: { frontier: { checks: 69, tokens: 5_679_096 }, deepseek: { checks: 56, tokens: 13_394_249 } } },
  { id: "angular", name: "Angular 22", psp: null, bundleKb: 2330,
    runs: { frontier: { checks: 47, tokens: 3_222_097 }, deepseek: { checks: 62, tokens: 14_133_716 } } },
  { id: "vanilla", name: "Vanilla", note: "No framework", baseline: true, psp: 6.26, bundleKb: 136,
    runs: { frontier: { checks: 63, tokens: 3_945_830 }, deepseek: { checks: 62, tokens: 14_814_848 } } },
  { id: "octane", name: "Octane", psp: 16.05 },
];
