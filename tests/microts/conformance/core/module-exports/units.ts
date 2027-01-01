import type { f64 } from "@pocketjs/framework/solid/std";

export const PER_INCH: f64 = 2.5;

export const toCentimetres = (inches: f64): f64 => inches * PER_INCH;
