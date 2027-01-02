// The body of a loop over one part of an object writes another part, or is a closure that is not called.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Group {
  n: i32;
  list: i32[];
}

export function case_element_around_the_loop(): i32 {
  const groups: Group[] = [{ n: 1, list: [1, 2] }];
  groups[0]!.list.forEach((x) => {
    for (const group of groups) group.n += x;
  });
  return groups[0]!.n;
}

export function case_sibling_shortened(): { rows: i32[]; names: i32[] } {
  const r: { rows: i32[]; names: i32[] } = { rows: [1, 2], names: [3, 4] };
  const drop = (): void => {
    r.names.shift();
  };
  for (const row of r.rows) if (row > 0) drop();
  return r;
}

interface Point {
  n: i32;
}

const ignore = (_f: () => void): void => {};
const state: { point: Point } = { point: { n: 1 } };

export function case_closure_not_called(): i32 {
  const s = state;
  ignore(() => {
    s.point.n++;
  });
  return state.point.n;
}

const keep = (points: Point[]): void => {
  ignore(() => {
    points.shift();
  });
};

export function case_closure_of_a_parameter(): i32 {
  const points: Point[] = [{ n: 1 }];
  keep(points);
  return points.length;
}

export function case_closure_of_a_loop_variable(): i32 {
  const points: Point[] = [{ n: 1 }];
  for (const point of points) {
    ignore(() => {
      point.n += 1;
    });
  }
  return points[0]!.n;
}

type Choice = { kind: "a"; point: Point } | { kind: "b"; points: Point[] };
const choices: Choice[] = [{ kind: "b", points: [{ n: 1 }] }];
const chosen: Choice =
  choices[0]!.kind === "a" ? { kind: "a", point: { n: 1 } } : { kind: "b", points: [{ n: 1 }] };

const bump = (): void => {
  if (chosen.kind === "a") chosen.point.n += 1;
};

export function case_other_member(): i32 {
  let sum: i32 = 0;
  if (chosen.kind === "b") {
    for (const point of chosen.points) {
      bump();
      sum += point.n;
    }
  }
  return sum;
}
