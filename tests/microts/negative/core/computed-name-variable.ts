// The name of a property is the value of a variable.
import type { i32 } from "@pocketjs/framework/solid/std";

type Axis = "x" | "y";

export function case_variable_name(): i32 {
  const axes: Axis[] = ["y"];
  const axis = axes[0]!;
  const offset: Partial<Record<Axis, i32>> = { [axis]: 4 }; // @error MT2002
  return offset.y ?? 0;
}
