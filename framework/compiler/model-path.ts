import { existsSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** `./app` beside `app.ts` and `app.tsx` names the model, `app.ts`, as in
 *  TypeScript's resolution. Bun's resolver tries `.tsx` first. */
export function resolveModelPath(importer: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".") || /\.[^/]+$/.test(specifier)) return;
  const base = resolve(dirname(importer), specifier);
  return existsSync(base + ".ts") && existsSync(base + ".tsx") ? realpathSync(base + ".ts") : undefined;
}

/** Stand-ins for models that exist as declarations only. The build driver
 *  passes the provider: generating one takes the MicroTS view analysis
 *  (microts/compiler/aot-previews.ts). */
export interface ModelPreviews {
  resolve(importer: string, specifier: string, entry?: string): { path: string; code: string } | undefined;
}
