// framework/compiler/palette.ts — reduce an RGBA image to 256 colors for an
// INDEXED8 IMG entry. Deterministic; exact when the image has at most 256 colors.

export interface IndexedImage {
  /** 256 RGBA entries. */
  palette: Uint8Array;
  indices: Uint8Array;
}

const COLORS = 256;

/** Distance in premultiplied space: the color of a transparent pixel is moot. */
function nearest(palette: Float64Array, count: number, r: number, g: number, b: number, a: number): number {
  const k = a / 255;
  let best = 0, distance = Infinity;
  for (let i = 0; i < count; i++) {
    const at = i * 4, q = palette[at + 3]! / 255;
    const dr = r * k - palette[at]! * q, dg = g * k - palette[at + 1]! * q, db = b * k - palette[at + 2]! * q, da = a - palette[at + 3]!;
    const d = dr * dr + dg * dg + db * db + da * da;
    if (d < distance) { distance = d; best = i; }
  }
  return best;
}

/** Median cut over weighted RGBA colors, refined by k-means. */
function choosePalette(points: number[][]): { palette: Float64Array; count: number } {
  const palette = new Float64Array(COLORS * 4);
  if (points.length <= COLORS) {
    points.forEach((p, i) => palette.set(p.slice(0, 4), i * 4));
    return { palette, count: points.length };
  }
  const spread = (box: number[][]) => {
    const axes = [0, 1, 2, 3].map(axis => {
      let sum = 0, squares = 0, weight = 0;
      for (const p of box) { sum += p[axis]! * p[4]!; squares += p[axis]! ** 2 * p[4]!; weight += p[4]!; }
      return squares - (sum * sum) / weight;
    });
    const axis = axes.indexOf(Math.max(...axes));
    return { axis, error: axes[axis]! };
  };
  const boxes = [{ box: points, ...spread(points) }];
  while (boxes.length < COLORS) {
    const at = boxes.reduce((best, entry, i) => (entry.error > boxes[best]!.error ? i : best), 0);
    const { box, axis, error } = boxes[at]!;
    if (error <= 0) break;
    box.sort((a, b) => a[axis]! - b[axis]!);
    let half = box.reduce((sum, p) => sum + p[4]!, 0) / 2, cut = 0;
    while (cut < box.length - 1 && half > 0) half -= box[cut++]![4]!;
    const parts = [box.slice(0, cut), box.slice(cut)].map(part => ({ box: part, ...spread(part) }));
    boxes.splice(at, 1, ...parts);
  }
  const mean = (members: number[][], slot: number) => {
    const sum = [0, 0, 0, 0];
    let weight = 0;
    for (const p of members) { weight += p[4]!; for (let i = 0; i < 4; i++) sum[i] += p[i]! * p[4]!; }
    if (weight > 0) palette.set(sum.map(v => v / weight), slot * 4);
  };
  boxes.forEach((entry, i) => mean(entry.box, i));
  for (let round = 0; round < 4; round++) {
    const members: number[][][] = Array.from({ length: boxes.length }, () => []);
    for (const p of points) members[nearest(palette, boxes.length, p[0]!, p[1]!, p[2]!, p[3]!)]!.push(p);
    members.forEach(mean);
  }
  return { palette, count: boxes.length };
}

/** Floyd-Steinberg dithering spreads the color error of opaque pixels. */
export function quantizeRgba(rgba: Uint8Array, width: number): IndexedImage {
  const total = rgba.length / 4;
  const collect = (mask: number) => {
    const groups = new Map<number, number[]>();
    for (let i = 0; i < total; i++) {
      const at = i * 4, a = rgba[at + 3]!;
      const color = a === 0 ? [0, 0, 0, 0] : [rgba[at]!, rgba[at + 1]!, rgba[at + 2]!, a];
      const key = color.reduce((sum, value) => sum * 256 + (value & mask), 0);
      const group = groups.get(key) ?? [0, 0, 0, 0, 0];
      groups.set(key, group);
      color.forEach((value, c) => { group[c] += value; });
      group[4]++;
    }
    return [...groups.values()].map(g => [g[0]! / g[4]!, g[1]! / g[4]!, g[2]! / g[4]!, g[3]! / g[4]!, g[4]!]);
  };
  // Above 4096 colors, similar ones share a group before the cut.
  let points = collect(0xff);
  if (points.length > 4096) points = collect(0xf8);
  const { palette, count } = choosePalette(points);
  // An average over almost opaque pixels must not make opaque ones blend.
  if (points.length > COLORS) for (let at = 3; at < count * 4; at += 4) if (palette[at]! >= 248) palette[at] = 255;
  const bytes = new Uint8Array(COLORS * 4);
  for (let i = 0; i < count * 4; i++) bytes[i] = Math.round(palette[i]!);
  const exact = new Float64Array(bytes);
  const indices = new Uint8Array(total);
  let carry = new Float64Array((width + 2) * 3), below = new Float64Array((width + 2) * 3);
  for (let i = 0; i < total; i++) {
    const x = i % width;
    if (x === 0) { carry = below; below = new Float64Array((width + 2) * 3); }
    const at = i * 4, e = (x + 1) * 3, a = rgba[at + 3]!;
    const color = [0, 1, 2].map(c => Math.min(255, Math.max(0, rgba[at + c]! + (a === 255 ? carry[e + c]! : 0))));
    const index = nearest(exact, count, color[0]!, color[1]!, color[2]!, a);
    indices[i] = index;
    if (a !== 255) continue;
    for (let c = 0; c < 3; c++) {
      const error = color[c]! - bytes[index * 4 + c]!;
      carry[e + 3 + c] += (error * 7) / 16;
      below[e - 3 + c] += (error * 3) / 16;
      below[e + c] += (error * 5) / 16;
      below[e + 3 + c] += error / 16;
    }
  }
  return { palette: bytes, indices };
}
