import type { f64, i32 } from "@pocketjs/framework/solid/std";

type Shape =
  | { kind: "circle"; radius: f64 }
  | { kind: "rect"; width: f64; height: f64 }
  | { kind: "empty" };

type Command =
  | { type: "move"; dx: i32; dy: i32 }
  | { type: "say"; text: string }
  | { type: "batch"; commands: string[] };

const shapes: Shape[] = [{ kind: "circle", radius: 2 }, { kind: "rect", width: 3, height: 4.5 }, { kind: "empty" }];

function area(shape: Shape): f64 {
  switch (shape.kind) {
    case "circle":
      return 3 * shape.radius * shape.radius;
    case "rect":
      return shape.width * shape.height;
    case "empty":
      return 0;
  }
}

export function case_area(): f64[] {
  return shapes.map(area);
}

export function case_construct(): Shape[] {
  const square = (side: f64): Shape => ({ kind: "rect", width: side, height: side });
  return [square(2), { kind: "empty" }, { kind: "circle", radius: 0.5 }];
}

export function case_never_guard(): string[] {
  const name = (shape: Shape): string => {
    switch (shape.kind) {
      case "circle":
        return "round";
      case "rect":
        return "boxy";
      case "empty":
        return "nothing";
      default: {
        const unhandled: never = shape;
        return unhandled;
      }
    }
  };
  return shapes.map((shape) => name(shape));
}

export function case_assert_never(): i32 {
  const assertNever = (_: never): never => {
    throw new Error("unexpected shape");
  };
  const corners = (shape: Shape): i32 => {
    switch (shape.kind) {
      case "circle":
      case "empty":
        return 0;
      case "rect":
        return 4;
      default:
        return assertNever(shape);
    }
  };
  let total: i32 = 0;
  for (const shape of shapes) total += corners(shape);
  return total;
}

export function case_stacked_members(): boolean[] {
  const visible = (shape: Shape): boolean => {
    switch (shape.kind) {
      case "circle":
      case "rect":
        return true;
      case "empty":
        return false;
    }
  };
  return shapes.map((shape) => visible(shape));
}

export function case_default_clause(): string[] {
  const describe = (shape: Shape): string => {
    switch (shape.kind) {
      case "circle":
        return `circle ${shape.radius}`;
      default:
        return `other ${shape.kind}`;
    }
  };
  return shapes.map((shape) => describe(shape));
}

export function case_statements_in_clauses(): string {
  const commands: Command[] = [
    { type: "move", dx: 2, dy: -1 },
    { type: "say", text: "hi" },
    { type: "batch", commands: ["a", "b"] },
    { type: "move", dx: 1, dy: 1 },
  ];
  let x: i32 = 0;
  let y: i32 = 0;
  const log: string[] = [];
  for (const command of commands) {
    switch (command.type) {
      case "move":
        x += command.dx;
        y += command.dy;
        break;
      case "say":
        log.push(command.text);
        break;
      case "batch":
        for (const name of command.commands) log.push(name);
        break;
    }
  }
  return `${x},${y} ${log.join(" ")}`;
}
