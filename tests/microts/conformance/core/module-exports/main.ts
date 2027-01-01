import type { f64 } from "@pocketjs/framework/solid/std";
import { area, makeUnit, outline, PER_INCH, toCentimetres, type Square } from "./index.ts";
import unit from "./shapes.ts";
import { area as areaOf } from "./shapes.ts";

// The same name as a private function of another module.
const perimeter = (): string => "main";

export function case_export_list(): f64[] {
  const square: Square = { side: 3 };
  return [area(square), outline(square)];
}

export function case_default_export(): Square[] {
  return [unit(), makeUnit()];
}

export function case_renamed_import(): f64 {
  return areaOf({ side: 5 });
}

export function case_export_star(): f64[] {
  return [PER_INCH, toCentimetres(4)];
}

export function case_same_name_in_two_modules(): string {
  return perimeter();
}
