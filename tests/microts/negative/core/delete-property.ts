// An optional property is removed by assigning undefined.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_optional_property(): { name: string; size?: i32 } {
  const box: { name: string; size?: i32 } = { name: "b", size: 2 };
  delete box.size; // @error MT2001 "delete"
  return box;
}
