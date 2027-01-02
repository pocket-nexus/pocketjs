import { i32 } from "@pocketjs/framework/solid/std";

export function case_palindrome(): boolean[] {
  const isPalindrome = (text: string): boolean => {
    let left: i32 = 0;
    let right: i32 = text.length - 1;
    while (left < right) {
      if (text.charAt(left) !== text.charAt(right)) return false;
      left++;
      right--;
    }
    return true;
  };
  return [isPalindrome("level"), isPalindrome("levels"), isPalindrome(""), isPalindrome("上海自来水来自海上")];
}

export function case_reverse_words(): string {
  return "the quick brown fox".split(" ").reverse().join(" ");
}

export function case_word_wrap(): string[] {
  const wrap = (text: string, width: i32): string[] => {
    const lines: string[] = [];
    let line = "";
    for (const word of text.split(" ")) {
      if (line !== "" && line.length + 1 + word.length > width) {
        lines.push(line);
        line = word;
      } else {
        line = line === "" ? word : `${line} ${word}`;
      }
    }
    if (line !== "") lines.push(line);
    return lines;
  };
  return wrap("a handheld console with a small screen", 12);
}

export function case_run_length_encode(): string {
  const text = "aaabccdddd";
  let out = "";
  let i: i32 = 0;
  while (i < text.length) {
    const letter = text.charAt(i);
    let run: i32 = 1;
    while (i + run < text.length && text.charAt(i + run) === letter) run++;
    out += run > 1 ? `${letter}${run}` : letter;
    i += run;
  }
  return out;
}

export function case_run_length_decode(): string {
  let out = "";
  let last = "";
  for (const character of "a3bc2d4") {
    if (character >= "0" && character <= "9") {
      out += last.repeat(i32(parseInt(character)) - 1);
    } else {
      out += character;
      last = character;
    }
  }
  return out;
}

export function case_group_digits(): string[] {
  const group = (n: i32): string => {
    const digits = `${n}`;
    let out = "";
    for (let i: i32 = 0; i < digits.length; i++) {
      if (i > 0 && (digits.length - i) % 3 === 0) out += ",";
      out += digits.charAt(i);
    }
    return out;
  };
  return [group(7), group(1234), group(1234567), group(100000)];
}

export function case_edit_distance(): i32 {
  const a = "kitten";
  const b = "sitting";
  let previous: i32[] = [];
  for (let j: i32 = 0; j <= b.length; j++) previous.push(j);
  for (let i: i32 = 1; i <= a.length; i++) {
    const current: i32[] = [i];
    for (let j: i32 = 1; j <= b.length; j++) {
      const cost: i32 = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
      const substitute: i32 = previous[j - 1]! + cost;
      const edit: i32 = Math.min(previous[j]!, current[j - 1]!) + 1;
      current.push(Math.min(substitute, edit));
    }
    previous = current;
  }
  return previous[b.length]!;
}

export function case_tokenize(): string[] {
  const source = "12+(x1*3)";
  const tokens: string[] = [];
  let word = "";
  for (const character of source) {
    const isWord = (character >= "0" && character <= "9") || (character >= "a" && character <= "z");
    if (isWord) {
      word += character;
      continue;
    }
    if (word !== "") tokens.push(word);
    word = "";
    tokens.push(character);
  }
  if (word !== "") tokens.push(word);
  return tokens;
}
