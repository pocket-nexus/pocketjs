// The open key set is in an index signature of a parameter type.
import type { i32 } from "@pocketjs/framework/solid/std";

function size(headers: { [name: string]: string }): i32 { // @error MT1030
  return (headers["size"] ?? "").length;
}

export function case_parameter(): i32 {
  return size({ size: "12" });
}
