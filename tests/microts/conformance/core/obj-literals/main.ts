import type { f64, i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

interface Window {
  title: string;
  frame: { origin: Point; size: Point };
  opacity: f64;
  visible: boolean;
}

export function case_flat(): Point {
  return { x: 1, y: -2 };
}

export function case_shorthand(): Point {
  const x: i32 = 3;
  const y: i32 = 4;
  return { x, y };
}

export function case_field_order_is_free(): Point {
  return { y: 1, x: 2 };
}

export function case_nested(): Window {
  return {
    title: "main",
    frame: { origin: { x: 0, y: 0 }, size: { x: 480, y: 272 } },
    opacity: 0.5,
    visible: true,
  };
}

export function case_computed_fields(): Point {
  const base: i32 = 5;
  return { x: base * 2, y: base > 3 ? 1 : 0 };
}

export function case_evaluation_order(): string {
  const trace: string[] = [];
  const next = (name: string): i32 => {
    trace.push(name);
    return trace.length;
  };
  const point: Point = { y: next("y"), x: next("x") };
  return `${trace.join("")} ${point.x} ${point.y}`;
}

export function case_read_nested(): i32 {
  const window = case_nested();
  return window.frame.size.x - window.frame.origin.y;
}

export function case_quoted_and_reserved_names(): { type: string; "data-id": i32 } {
  return { type: "row", "data-id": 7 };
}

export function case_anonymous_type(): string {
  const entry: { key: string; value: i32 } = { key: "hp", value: 9 };
  return `${entry.key}=${entry.value}`;
}

export function case_arrays_inside(): { name: string; tags: string[] } {
  const tags: string[] = ["new"];
  return { name: "item", tags: [...tags, "hot"] };
}

export function case_inferred_literal(): string {
  const size = { w: 12, h: 3, unit: "px" };
  const area: i32 = size.w * size.h;
  return `${area}${size.unit}`;
}
