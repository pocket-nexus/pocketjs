import type { i32 } from "@pocketjs/framework/solid/std";

function dayName(day: i32): string {
  switch (day) {
    case 0:
      return "Sunday";
    case 1:
      return "Monday";
    case 6:
      return "Saturday";
    default:
      return "weekday";
  }
}

export function case_number(): string[] {
  return [dayName(0), dayName(1), dayName(3), dayName(6), dayName(-1)];
}

export function case_string(): i32[] {
  const key = (name: string): i32 => {
    switch (name) {
      case "up":
        return -1;
      case "down":
        return 1;
      default:
        return 0;
    }
  };
  return [key("up"), key("down"), key("left"), key("")];
}

export function case_break(): string {
  let text = "";
  for (let i: i32 = 0; i < 4; i++) {
    switch (i) {
      case 0:
        text += "zero ";
        break;
      case 2:
        text += "two ";
        break;
      default:
        text += "other ";
        break;
    }
  }
  return text;
}

export function case_without_default(): i32 {
  let value: i32 = 5;
  switch (value) {
    case 1:
      value = 100;
      break;
  }
  return value;
}

export function case_block_clause(): i32 {
  const mode: i32 = 2;
  switch (mode) {
    case 1: {
      const width: i32 = 10;
      return width;
    }
    case 2: {
      const width: i32 = 20;
      return width * 2;
    }
  }
  return 0;
}

export function case_named_constants(): string[] {
  const IDLE: i32 = 10;
  const BUSY: i32 = 20;
  const name = (state: i32): string => {
    switch (state) {
      case IDLE:
        return "idle";
      case BUSY:
        return "busy";
    }
    return "unknown";
  };
  return [name(10), name(20), name(30)];
}

export function case_continue_inside(): i32 {
  let sum: i32 = 0;
  for (let i: i32 = 0; i < 6; i++) {
    switch (i % 3) {
      case 0:
        continue;
      case 1:
        sum += 10;
        break;
    }
    sum += 1;
  }
  return sum;
}

export function case_nested(): string[] {
  const describe = (a: i32, b: i32): string => {
    switch (a) {
      case 0:
        switch (b) {
          case 0:
            return "both zero";
          default:
            break;
        }
        return "a zero";
      default:
        return "a nonzero";
    }
  };
  return [describe(0, 0), describe(0, 1), describe(1, 0)];
}

export function case_scrutinee_evaluated_once(): i32[] {
  let calls: i32 = 0;
  const next = (): i32 => {
    calls += 1;
    return 3;
  };
  let hit: i32 = 0;
  switch (next()) {
    case 1:
      hit = 1;
      break;
    case 2:
      hit = 2;
      break;
    case 3:
      hit = 3;
      break;
  }
  return [calls, hit];
}
