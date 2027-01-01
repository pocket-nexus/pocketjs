// An absent property of the spread object leaves the earlier value.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Style {
  width: i32;
  height: i32;
  title: string;
}

const base: Style = { width: 100, height: 50, title: "base" };

const merge = (patch: Partial<Style>): Style => ({ ...base, ...patch });

export function case_nothing_present(): Style {
  return merge({});
}

export function case_one_present(): Style {
  return merge({ height: 8 });
}

export function case_all_present(): Style {
  return merge({ width: 1, height: 2, title: "patch" });
}

export function case_fields_then_partial(): Style {
  const options: { title?: string } = { title: "given" };
  const none: { title?: string } = {};
  const first: Style = { width: 1, height: 1, title: "default", ...options };
  const second: Style = { width: 1, height: 1, title: "default", ...none };
  return first.title === "given" ? second : first;
}
