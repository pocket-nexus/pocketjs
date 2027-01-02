// The default export is an object.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Settings {
  name: string;
  level: i32;
}

const settings: Settings = { name: "main", level: 1 };

export default settings;
