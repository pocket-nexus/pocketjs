import type { i32 } from "@pocketjs/framework/solid/std";

type Event =
  | { type: "hit"; target: string; damage: i32 }
  | { type: "heal"; target: string; amount: i32 }
  | { type: "wait" };

export let events: Event[] = [];
export const probes = ["events"];

export function case_push(): i32 {
  events.push({ type: "hit", target: "orc", damage: 7 });
  events.push({ type: "wait" });
  events.push({ type: "heal", target: "ada", amount: 3 });
  return events.length;
}

export function case_filter_by_tag(): i32 {
  return events.filter((event) => event.type !== "wait").length;
}

export function case_sum_of_one_member(): i32 {
  let damage: i32 = 0;
  for (const event of events) if (event.type === "hit") damage += event.damage;
  return damage;
}

export function case_filter_narrows(): string[] {
  const targeted = events.filter((event) => event.type !== "wait");
  return targeted.map((event) => event.target);
}

export function case_find_member(): string {
  const heal = events.find((event) => event.type === "heal");
  return heal === undefined ? "none" : `${heal.target} ${heal.amount}`;
}

export function case_replace_element(): void {
  events[1] = { type: "hit", target: "bat", damage: 1 };
}

export function case_map_to_same_union(): void {
  events = events.map((event): Event => (event.type === "hit" ? { ...event, damage: event.damage * 2 } : event));
}

export function case_to_text(): string[] {
  return events.map((event) => {
    switch (event.type) {
      case "hit":
        return `${event.target} -${event.damage}`;
      case "heal":
        return `${event.target} +${event.amount}`;
      case "wait":
        return "...";
    }
  });
}
