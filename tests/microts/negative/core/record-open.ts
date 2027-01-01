// The keys of the record are any strings.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_local(): i32 {
  const ages: Record<string, i32> = { ada: 36 }; // @error MT1030
  return ages["ada"] ?? 0;
}
