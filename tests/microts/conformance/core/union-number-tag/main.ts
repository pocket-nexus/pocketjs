// A discriminant whose values are numbers or members of an enum.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

type Packet = { code: 0 } | { code: 1; size: i32 } | { code: 200; body: string };

const packets = (): Packet[] => [{ code: 1, size: 4 }, { code: 0 }, { code: 200, body: "ok" }];

export function case_construct(): Packet[] {
  return packets();
}

export function case_switch(): string[] {
  const show = (packet: Packet): string => {
    switch (packet.code) {
      case 0:
        return "end";
      case 1:
        return `size ${packet.size}`;
      case 200:
        return `body ${packet.body}`;
    }
  };
  return packets().map((packet) => show(packet));
}

export function case_if(): i32 {
  let size: i32 = 0;
  for (const packet of packets()) {
    if (packet.code === 1) size += packet.size;
    else if (packet.code === 200) size += packet.body.length * 10;
  }
  return size;
}

export function case_tag_as_number(): i32 {
  let sum: i32 = 0;
  for (const packet of packets()) {
    const code: i32 = packet.code;
    sum += code;
  }
  return sum;
}

enum Kind {
  Circle,
  Box,
}

type Shape = { kind: Kind.Circle; radius: f64 } | { kind: Kind.Box; width: f64; height: f64 };

const shapes: Shape[] = [
  { kind: Kind.Circle, radius: 2 },
  { kind: Kind.Box, width: 3, height: 0.5 },
];

export function case_numeric_enum_switch(): f64[] {
  const extent = (shape: Shape): f64 => {
    switch (shape.kind) {
      case Kind.Circle:
        return shape.radius * 2;
      case Kind.Box:
        return shape.width;
    }
  };
  return shapes.map((shape) => extent(shape));
}

export function case_numeric_enum_first_member_is_zero(): boolean[] {
  return shapes.map((shape) => shape.kind === Kind.Circle && shape.radius > 1);
}

export function case_numeric_enum_as_value(): Shape[] {
  return shapes;
}

enum Mode {
  Read = "r",
  Write = "w",
}

type Access = { mode: Mode.Read; from: i32 } | { mode: Mode.Write; text: string };

export function case_string_enum(): string[] {
  const accesses: Access[] = [
    { mode: Mode.Read, from: 3 },
    { mode: Mode.Write, text: "abc" },
  ];
  return accesses.map((access) => (access.mode === Mode.Read ? `${access.mode}${access.from}` : `${access.mode}${access.text}`));
}
