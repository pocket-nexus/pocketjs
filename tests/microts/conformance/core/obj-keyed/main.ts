import type { i32 } from "@pocketjs/framework/solid/std";

type Resource = "wood" | "stone" | "gold";

const labels: Record<Resource, string> = { wood: "Wood", stone: "Stone", gold: "Gold" };
const order: Resource[] = ["gold", "wood", "stone"];

export function case_read(): string[] {
  return order.map((resource) => labels[resource]);
}

export function case_constant_key(): string {
  return labels["stone"] + labels.gold;
}

export function case_write(): Record<Resource, i32> {
  const stock: Record<Resource, i32> = { wood: 1, stone: 2, gold: 3 };
  const spent: Resource = order[0]!;
  stock[spent] = 0;
  return stock;
}

export function case_count(): Record<Resource, i32> {
  const counts: Record<Resource, i32> = { wood: 0, stone: 0, gold: 0 };
  const found: Resource[] = ["wood", "gold", "wood"];
  for (const resource of found) counts[resource] += 1;
  return counts;
}

export function case_nested_value(): i32 {
  const prices: Record<Resource, { buy: i32; sell: i32 }> = {
    wood: { buy: 2, sell: 1 },
    stone: { buy: 4, sell: 3 },
    gold: { buy: 90, sell: 80 },
  };
  let total: i32 = 0;
  for (const resource of order) total += prices[resource].buy - prices[resource].sell;
  return total;
}

export function case_array_values(): i32[] {
  const groups: Record<"odd" | "even", i32[]> = { odd: [], even: [] };
  for (const n of [1, 2, 3, 4, 5]) groups[n % 2 === 0 ? "even" : "odd"].push(n);
  return [...groups.even, ...groups.odd];
}
