// PocketUI ui/join.ts — a joined group: children that read as one control.
//
// A stack marked `joined` (a Segmented's segments, buttons that belong
// together) makes one outline of its children in any theme, and the engine
// does it, not the theme or the component: the children touch; where two
// meet the corners are square and one hairline runs between them (the
// selected one's, where one of the two is, so a selection keeps its whole
// edge); a light inside a part runs up to the seam. A theme paints a segment
// as it would paint it alone.
//
// A group that paints a ground of its own (a track) is the outline itself:
// its children are thumbs on it and keep their own shape.
//
// The core rounds a box's four corners alike, so a square corner is painted
// over a round one: a strip of the edge's colour, then the body, then a strip
// of the body's fill, each as deep as the radius, on each joined side.
import type { Fill, Layer, Paint } from "./theme.ts";

/** A colour that hides what is under it: "#rrggbb", or "#rrggbbaa" with aa at its most. */
export const opaque = (color: string): boolean => color.length <= 7 || color.slice(7).toLowerCase() === "ff";

/** A group painted so has a ground of its own: it is a track, and its children are thumbs on it. */
export const isTrack = (paint: Paint): boolean => paint.fill !== undefined || paint.gradient !== undefined || paint.border !== undefined || paint.bevel !== undefined;

/**
 * Whether the engine can join a part painted so. An edge is drawn as a ring
 * with the body inside it, so that a side can leave it out; that needs a body
 * that hides the ring under it.
 */
export function joinable(paint: Paint): boolean {
  if (paint.border === undefined || paint.borderWidth === 0) return true;
  return paint.gradient ? paint.gradient.every(opaque) : paint.fill !== undefined && opaque(paint.fill);
}

/** Where a part meets a neighbour in a joined group: "edge", it draws the hairline between them; "open", the neighbour does. */
export type SeamSide = "edge" | "open";

/** A part's place in a joined group, along the group's axis: the side before it and the side after it. */
export interface Seam {
  readonly axis: "h" | "v";
  readonly before?: SeamSide;
  readonly after?: SeamSide;
}

export const NO_SEAM: Seam = { axis: "h" };

export const sameSeam = (a: Seam, b: Seam): boolean => a === b || (a.axis === b.axis && a.before === b.before && a.after === b.after);

/** One child of a joined group, as the seams see it. */
export interface Joinable {
  hidden: boolean;
  selected: boolean;
}

/**
 * The seams of a joined group's children, in order. A hidden child takes no
 * part: its neighbours meet. Of two that meet, the first draws the hairline,
 * unless only the second is selected.
 */
export function assignSeams(children: readonly Joinable[], axis: "h" | "v"): Seam[] {
  const out: Seam[] = children.map(() => NO_SEAM);
  let prev = -1;
  for (let i = 0; i < children.length; i++) {
    if (children[i]!.hidden) continue;
    if (prev >= 0) {
      const later = children[i]!.selected && !children[prev]!.selected;
      out[prev] = { ...out[prev]!, axis, after: later ? "open" : "edge" };
      out[i] = { ...out[i]!, axis, before: later ? "edge" : "open" };
    }
    prev = i;
  }
  return out;
}

type Side = "l" | "t" | "r" | "b";

/** The joined sides of a seam, as box sides. */
export function seamSides(seam: Seam): [Side, SeamSide][] {
  const out: [Side, SeamSide][] = [];
  if (seam.before) out.push([seam.axis === "h" ? "l" : "t", seam.before]);
  if (seam.after) out.push([seam.axis === "h" ? "r" : "b", seam.after]);
  return out;
}

/** What a joined part paints with. */
export interface JoinPaint {
  radius: number;
  /** the edge drawn as a ring around `body`, when the part has one */
  edge?: { color: string; width: number };
  /** the part's fill inside its edge, or its whole fill when it has no edge */
  fill: Fill;
  /** the theme's layers under the content */
  under: readonly Layer[];
}

/**
 * The layers a part in a joined group paints under its content, the body
 * inside its edge first when it has one (the part's own box then fills with
 * the edge's colour).
 */
export function joinLayers(seam: Seam, paint: JoinPaint): Layer[] {
  const sides = seamSides(seam);
  const { radius, edge } = paint;
  const width = edge ? edge.width : 0;
  const layers: Layer[] = [];
  const square = radius > 0;
  if (edge) {
    if (square) for (const [side] of sides) layers.push(strip(side, 0, 0, radius, { fill: edge.color }));
    const body: Layer = { l: width, t: width, r: width, b: width, radius: Math.max(0, radius - width), ...fillOf(paint.fill) };
    for (const [side, kind] of sides) if (kind === "open") (body as Record<Side, number>)[side] = 0;
    layers.push(body);
  }
  if (square && (paint.fill.fill !== undefined || paint.fill.gradient)) {
    for (const [side, kind] of sides) layers.push(strip(side, kind === "open" ? 0 : width, width, radius, alongSide(paint.fill, side)));
  }
  // a light kept clear of a round corner runs up to the seam instead
  for (const layer of paint.under) {
    let at = layer;
    for (const [side, kind] of sides) {
      const inset = layer[side];
      const sized = side === "l" || side === "r" ? layer.w !== undefined : layer.h !== undefined || layer.hFrac !== undefined;
      if (inset !== undefined && !sized && inset <= radius) at = { ...at, [side]: kind === "open" ? 0 : width };
    }
    layers.push(at);
  }
  return layers;
}

/** A strip along one side: `offset` in from it, `cross` in from the two sides across, `depth` deep. */
function strip(side: Side, offset: number, cross: number, depth: number, fill: Fill): Layer {
  switch (side) {
    case "l":
      return { l: offset, t: cross, b: cross, w: depth, ...fill };
    case "r":
      return { r: offset, t: cross, b: cross, w: depth, ...fill };
    case "t":
      return { t: offset, l: cross, r: cross, h: depth, ...fill };
    case "b":
      return { b: offset, l: cross, r: cross, h: depth, ...fill };
  }
}

function fillOf(fill: Fill): Fill {
  return fill.gradient ? { gradient: fill.gradient, gradientDir: fill.gradientDir, gradientMid: fill.gradientMid } : { fill: fill.fill };
}

/**
 * A fill for a strip on one side. A gradient that runs across the strip is the
 * same in it as in the whole; one that runs along it would start again inside
 * the strip, so the strip takes the colour at that end.
 */
function alongSide(fill: Fill, side: Side): Fill {
  const gradient = fill.gradient;
  if (!gradient) return { fill: fill.fill };
  const dir = fill.gradientDir ?? "down";
  const vertical = dir === "down" || dir === "up";
  if (vertical === (side === "l" || side === "r")) return fillOf(fill);
  const start = (dir === "down" && side === "t") || (dir === "up" && side === "b") || (dir === "right" && side === "l") || (dir === "left" && side === "r");
  return { fill: start ? gradient[0] : gradient[gradient.length - 1] };
}
