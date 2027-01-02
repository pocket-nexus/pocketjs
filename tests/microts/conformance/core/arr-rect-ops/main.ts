import { copyRect, fill, fillRect, type i32 } from "@pocketjs/framework/solid/std";

const WIDTH: i32 = 5;
const HEIGHT: i32 = 4;

const canvas = (): i32[] => fill(WIDTH * HEIGHT, 0);

function rows(pixels: readonly i32[]): string[] {
  const out: string[] = [];
  for (let y: i32 = 0; y < HEIGHT; y++) out.push(pixels.slice(y * WIDTH, (y + 1) * WIDTH).join(""));
  return out;
}

export function case_fill_rect(): string[] {
  const pixels = canvas();
  fillRect(pixels, 1 * WIDTH + 1, WIDTH, 3, 2, 7);
  return rows(pixels);
}

export function case_fill_rect_past_the_end(): string[] {
  const pixels = canvas();
  fillRect(pixels, 3 * WIDTH + 3, WIDTH, 2, 4, 1);
  return rows(pixels);
}

export function case_fill_rect_before_the_start(): string[] {
  const pixels = canvas();
  fillRect(pixels, -WIDTH + 1, WIDTH, 2, 3, 1);
  return rows(pixels);
}

export function case_fill_rect_empty(): string[] {
  const pixels = canvas();
  fillRect(pixels, 0, WIDTH, 0, 4, 1);
  fillRect(pixels, 0, WIDTH, 3, 0, 1);
  return rows(pixels);
}

const sprite: i32[] = [1, 2, 0, 3, 4, 0];

export function case_copy_rect(): string[] {
  const pixels = canvas();
  copyRect(pixels, 1 * WIDTH + 2, WIDTH, sprite, 0, 3, 2, 2);
  return rows(pixels);
}

export function case_copy_rect_skip(): string[] {
  const pixels: i32[] = fill(WIDTH * HEIGHT, 9);
  copyRect(pixels, 0, WIDTH, sprite, 0, 3, 3, 2, 0);
  return rows(pixels);
}

export function case_copy_rect_clips(): string[] {
  const pixels = canvas();
  copyRect(pixels, 3 * WIDTH + 1, WIDTH, sprite, 0, 3, 3, 2);
  return rows(pixels);
}

export function case_scroll_up(): string[] {
  const pixels: i32[] = Array.from({ length: WIDTH * HEIGHT }, (_, index) => index % 10);
  copyRect(pixels, 0, WIDTH, pixels, WIDTH, WIDTH, WIDTH, HEIGHT - 1);
  return rows(pixels);
}

export function case_scroll_down(): string[] {
  const pixels: i32[] = Array.from({ length: WIDTH * HEIGHT }, (_, index) => index % 10);
  copyRect(pixels, WIDTH, WIDTH, pixels, 0, WIDTH, WIDTH, HEIGHT - 1);
  return rows(pixels);
}
