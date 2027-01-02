// The computed name follows a spread in a function that updates one property.
import type { i32 } from "@pocketjs/framework/solid/std";

type Resource = "wood" | "gold";
type Stock = Record<Resource, i32>;

const store = (stock: Stock, resource: Resource, amount: i32): Stock => ({
  ...stock,
  [resource]: amount, // @error MT2002
});

export function case_updated_copy(): Stock {
  return store({ wood: 1, gold: 2 }, "gold", 5);
}
