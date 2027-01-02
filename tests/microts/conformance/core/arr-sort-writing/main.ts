// A comparator writes the elements it compares. Each write gives the same value however often
// the sort compares an element.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Sprite {
  name: string;
  y: i32;
  height: i32;
  /** The lower edge; -1 until a comparison computes it. */
  foot: i32;
}

const sprite = (name: string, y: i32, height: i32): Sprite => ({ name, y, height, foot: -1 });

const sprites = (): Sprite[] => [sprite("tree", 10, 50), sprite("rock", 30, 8), sprite("hero", 20, 20), sprite("sign", 5, 10)];

const text = (list: readonly Sprite[]): string => list.map((one) => `${one.name}:${one.foot}`).join(" ");

export function case_both_elements(): string {
  const list = sprites();
  list.sort((a, b) => {
    a.foot = a.y + a.height;
    b.foot = b.y + b.height;
    return a.foot - b.foot;
  });
  return text(list);
}

export function case_first_element_only(): i32[] {
  const list = sprites();
  list.sort((a, b) => {
    a.height = 0;
    return a.y - b.y;
  });
  return list.map((one) => one.y);
}

function footOf(one: Sprite): i32 {
  if (one.foot < 0) one.foot = one.y + one.height;
  return one.foot;
}

function byFoot(a: Sprite, b: Sprite): i32 {
  return footOf(a) - footOf(b);
}

export function case_through_helpers(): string {
  const list = sprites();
  list.sort(byFoot);
  return text(list);
}

export function case_written_after_sort(): string {
  const list = sprites();
  list.sort(byFoot);
  list[0]!.foot += 1000;
  return text(list);
}

class Layer {
  private readonly sprites: Sprite[] = sprites();
  sorted = 0;

  draw(): string {
    this.sprites.sort((a, b) => {
      this.sorted = 1;
      return footOf(b) - footOf(a);
    });
    return text(this.sprites);
  }
}

export function case_field_of_a_class(): string {
  const layer = new Layer();
  const first = layer.draw();
  return `${first} / ${layer.draw()} / ${layer.sorted}`;
}

export function case_new_array(): string {
  return text(sprites().toSorted((a, b) => footOf(a) - footOf(b)));
}

export function case_new_array_of_a_local(): string {
  const list = sprites();
  const sorted = list.toSorted(byFoot);
  sorted[0]!.name = "first";
  return text(sorted);
}

export function case_absent_elements(): string {
  const list: (Sprite | undefined)[] = [undefined, ...sprites(), undefined];
  list.sort((a, b) => {
    if (a === undefined || b === undefined) return 0;
    return footOf(a) - footOf(b);
  });
  return list.map((one) => (one === undefined ? "-" : `${one.name}:${one.foot}`)).join(" ");
}

export function case_nested_arrays(): string {
  const rows: i32[][] = [[3, 1], [2, 9], [1, 5]];
  rows.sort((a, b) => {
    a[1] = 0;
    b[1] = 0;
    return a[0]! - b[0]!;
  });
  return rows.map((row) => row.join(",")).join(" ");
}

export function case_short_arrays(): i32 {
  const none: Sprite[] = [];
  const one = [sprite("only", 1, 2)];
  none.sort(byFoot);
  one.sort(byFoot);
  return none.length * 10 + one[0]!.foot;
}
