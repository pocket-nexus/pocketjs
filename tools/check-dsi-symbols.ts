import { readFileSync } from "node:fs";
/** The DSi program composes through the QuickJS facade: the native program creates and
 *  boots the Runtime, the program ticks it, the guest is attached, and the ROM's slot
 *  holds the bundle the repack writes. */
const requiredSymbols = [
  "pocket_qjs_program_create_host",
  "pocket_qjs_program_boot_source",
  "pocket_native_program_create_source",
  "pocket_native_program_boot",
  "pocket_runtime_tick",
  "pocket_qjs_program_destroy",
  "pocket_guest_quickjs_attach",
  "pocket_dsi_bundle_view",
  "pocket_dsi_bundle_slot",
  "pocket_dsi_present",
  "pocket_dsi_memory_source_vtable",
];

/** Inspect arm-none-eabi-nm --defined-only output from the linked ELF of programs/dsi. */
export function checkDsiSymbols(nm: string): void {
  const names = nm.split(/\r?\n/).map(line => line.trim().split(/\s+/).at(-1) ?? "");
  const missing = requiredSymbols.filter(symbol => !names.includes(symbol));
  if (missing.length) throw new Error(`DSi ELF lacks ${missing.join(", ")}`);
  console.log(`DSi ELF: facade/Runtime/slot/present/guest present (${requiredSymbols.length} symbols)`);
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error("usage: check-dsi-symbols.ts nintendo-dsi.nm");
  checkDsiSymbols(readFileSync(process.argv[2]!, "utf8"));
}
