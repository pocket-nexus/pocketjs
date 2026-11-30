import type { PocketFramework } from "../../contracts/spec/app-config.ts";
export type { PocketFramework };
export const FRAMEWORK_CHOICES = {
  solid: { label: "Solid", outputSuffix: "" },
  "vue-vapor": { label: "Vue Vapor", outputSuffix: ".vue-vapor" },
} satisfies Record<PocketFramework, { label: string; outputSuffix: string }>;
export function parseFramework(value: string | undefined, source: string): PocketFramework {
  if (value === undefined || value === "") return "solid";
  if (value === "solid" || value === "vue-vapor") return value;
  throw new Error(
    `PocketJS ${source}: built-in framework must be "solid" (default) or "vue-vapor" (AOT/legacy); external frameworks such as React, Svelte, Octane, Effect UI, and Angular target @pocketjs/framework/adapter`,
  );
}
