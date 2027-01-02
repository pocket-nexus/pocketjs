import type { f64 } from "@pocketjs/framework/solid/std";

export interface Square {
  side: f64;
}

const area = (square: Square): f64 => square.side * square.side;

function perimeter(square: Square): f64 {
  return square.side * 4;
}

export { area, perimeter as outline };

export default function unit(): Square {
  return { side: 1 };
}
