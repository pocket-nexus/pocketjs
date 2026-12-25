// A joined group (ui/join.ts): which parts meet, who draws the hairline
// between two, and the layers that square a rounded part where it meets one.
import { describe, expect, test } from "bun:test";
import { assignSeams, isTrack, joinable, joinLayers, NO_SEAM, type Seam } from "../../framework/src/pocketui/ui/join.ts";

const part = (selected = false, hidden = false) => ({ selected, hidden });

describe("the seams of a joined group", () => {
  test("the first meets one after it, the last one before it, the middle both; a lone part none", () => {
    expect(assignSeams([part(), part(), part()], "h")).toEqual([
      { axis: "h", after: "edge" },
      { axis: "h", before: "open", after: "edge" },
      { axis: "h", before: "open" },
    ]);
    expect(assignSeams([part()], "h")).toEqual([NO_SEAM]);
    expect(assignSeams([], "h")).toEqual([]);
  });

  test("of two that meet the first draws the hairline, unless only the second is selected", () => {
    const [a, b, c] = assignSeams([part(), part(true), part()], "h");
    // the selected one keeps its whole edge: its neighbours leave theirs out
    expect(a).toEqual({ axis: "h", after: "open" });
    expect(b).toEqual({ axis: "h", before: "edge", after: "edge" });
    expect(c).toEqual({ axis: "h", before: "open" });
    // two selected: the first draws it, as with none
    expect(assignSeams([part(true), part(true)], "v")).toEqual([
      { axis: "v", after: "edge" },
      { axis: "v", before: "open" },
    ]);
  });

  test("a hidden part takes no part: its neighbours meet", () => {
    expect(assignSeams([part(), part(false, true), part()], "h")).toEqual([{ axis: "h", after: "edge" }, NO_SEAM, { axis: "h", before: "open" }]);
    expect(assignSeams([part(false, true), part(), part(false, true)], "h")).toEqual([NO_SEAM, NO_SEAM, NO_SEAM]);
  });
});

describe("a joined part's layers", () => {
  const edge = { color: "#808080", width: 1 };
  const middle: Seam = { axis: "h", before: "open", after: "edge" };

  test("an edge left out on the open side, kept on the other, square on both", () => {
    const layers = joinLayers(middle, { radius: 5, edge, fill: { fill: "#ffffff" }, under: [] });
    const body = layers.find((layer) => layer.radius === 4)!;
    expect(body).toMatchObject({ l: 0, t: 1, r: 1, b: 1, fill: "#ffffff" });
    // the ring's corners squared on each joined side, before the body
    expect(layers.indexOf(body)).toBe(2);
    expect(layers.slice(0, 2)).toEqual([
      { l: 0, t: 0, b: 0, w: 5, fill: "#808080" },
      { r: 0, t: 0, b: 0, w: 5, fill: "#808080" },
    ]);
    // then the body's corners: up to the seam where it is open, inside its edge where it draws one
    expect(layers.slice(3)).toEqual([
      { l: 0, t: 1, b: 1, w: 5, fill: "#ffffff" },
      { r: 1, t: 1, b: 1, w: 5, fill: "#ffffff" },
    ]);
  });

  test("a gradient across a strip is kept; one along it gives the strip its end's colour", () => {
    const fill = { gradient: ["#ffffff", "#000000"] as const };
    const across = joinLayers({ axis: "h", after: "edge" }, { radius: 4, fill, under: [] });
    expect(across).toEqual([{ r: 0, t: 0, b: 0, w: 4, gradient: fill.gradient, gradientDir: undefined, gradientMid: undefined }]);
    const along = joinLayers({ axis: "v", before: "open", after: "edge" }, { radius: 4, fill, under: [] });
    expect(along).toEqual([
      { t: 0, l: 0, r: 0, h: 4, fill: "#ffffff" },
      { b: 0, l: 0, r: 0, h: 4, fill: "#000000" },
    ]);
  });

  test("a light kept clear of a round corner runs up to the seam; one sized along it stays", () => {
    const gloss = { l: 2, t: 1, r: 2, hFrac: 0.5, radius: 3, fill: "#ffffff80" };
    const dot = { l: 2, t: 2, w: 4, h: 4, fill: "#ff0000" };
    const layers = joinLayers(middle, { radius: 5, edge, fill: { fill: "#eeeeee" }, under: [gloss, dot] });
    expect(layers.at(-2)).toEqual({ ...gloss, l: 0, r: 1 });
    expect(layers.at(-1)).toEqual(dot);
  });

  test("no radius: nothing to square, only the edge left out", () => {
    expect(joinLayers(middle, { radius: 0, edge, fill: { fill: "#ffffff" }, under: [] })).toEqual([{ l: 0, t: 1, r: 1, b: 1, radius: 0, fill: "#ffffff" }]);
  });
});

describe("what a theme gives a group and its parts", () => {
  test("a group with a ground of its own is a track", () => {
    expect(isTrack({})).toBe(false);
    expect(isTrack({ pad: 2 })).toBe(false);
    expect(isTrack({ fill: "#202020", radius: 6 })).toBe(true);
    expect(isTrack({ bevel: { outerLight: "#ffffff", outerDark: "#000000" } })).toBe(true);
  });

  test("an edge can be left out only over a body that hides it", () => {
    expect(joinable({ radius: 4 })).toBe(true);
    expect(joinable({ border: "#808080", fill: "#ffffff" })).toBe(true);
    expect(joinable({ border: "#808080", gradient: ["#ffffff", "#eeeeeeff"] })).toBe(true);
    expect(joinable({ border: "#808080" })).toBe(false);
    expect(joinable({ border: "#808080", fill: "#ffffff80" })).toBe(false);
    expect(joinable({ border: "#808080", borderWidth: 0 })).toBe(true);
  });
});
