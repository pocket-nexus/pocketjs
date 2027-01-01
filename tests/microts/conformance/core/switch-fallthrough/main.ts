import type { i32 } from "@pocketjs/framework/solid/std";

export function case_stacked_labels(): string[] {
  const kind = (letter: string): string => {
    switch (letter) {
      case "a":
      case "e":
      case "i":
      case "o":
      case "u":
        return "vowel";
      case "y":
        return "sometimes";
      default:
        return "consonant";
    }
  };
  return [kind("a"), kind("u"), kind("y"), kind("z")];
}

export function case_fallthrough_body(): i32[] {
  const score = (level: i32): i32 => {
    let total: i32 = 0;
    switch (level) {
      case 3:
        total += 100;
      case 2:
        total += 10;
      case 1:
        total += 1;
        break;
      case 0:
        total = -1;
    }
    return total;
  };
  return [score(3), score(2), score(1), score(0), score(9)];
}

export function case_default_in_the_middle(): string[] {
  const name = (n: i32): string => {
    switch (n) {
      case 1:
        return "one";
      default:
        return "many";
      case 2:
        return "two";
    }
  };
  return [name(1), name(2), name(3)];
}

export function case_default_in_the_middle_falls_through(): i32[] {
  const run = (n: i32): i32 => {
    let out: i32 = 0;
    switch (n) {
      case 1:
        out += 1;
        break;
      default:
        out += 10;
      case 2:
        out += 100;
        break;
      case 3:
        out += 1000;
    }
    return out;
  };
  return [run(1), run(2), run(3), run(4)];
}

export function case_default_first(): string[] {
  const name = (n: i32): string => {
    let out = "";
    switch (n) {
      default:
        out += "default ";
      case 1:
        out += "one";
        break;
      case 2:
        out += "two";
    }
    return out;
  };
  return [name(0), name(1), name(2)];
}

export function case_default_stacked_with_case(): string[] {
  const pick = (n: i32): string => {
    switch (n) {
      case 1:
        return "one";
      case 2:
      default:
      case 3:
        return "rest";
    }
  };
  return [pick(1), pick(2), pick(3), pick(4)];
}

export function case_conditional_break(): string[] {
  const walk = (n: i32, stop: boolean): string => {
    let out = "";
    switch (n) {
      case 1:
        out += "a";
        if (stop) break;
        out += "b";
      case 2:
        out += "c";
    }
    return out;
  };
  return [walk(1, true), walk(1, false), walk(2, true)];
}

export function case_fallthrough_into_last(): i32 {
  let sum: i32 = 0;
  for (let i: i32 = 0; i < 4; i++) {
    switch (i) {
      case 1:
        sum += 5;
      case 3:
        sum += 1;
    }
  }
  return sum;
}
