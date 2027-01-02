// `&&` with a nullable string yields "", `null` or a number.
import type { i32 } from "@pocketjs/framework/solid/std";

const size = (text: string | null) => text && text.length; // @error MT1032

export function case_length(): boolean {
  return size("ab") === 2;
}
