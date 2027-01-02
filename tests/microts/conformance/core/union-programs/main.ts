import type { f64, i32 } from "@pocketjs/framework/solid/std";

type Expression =
  | { op: "number"; value: f64 }
  | { op: "add"; terms: Expression[] }
  | { op: "multiply"; terms: Expression[] }
  | { op: "negate"; operand: Expression[] };

const num = (value: f64): Expression => ({ op: "number", value });

function evaluate(expression: Expression): f64 {
  switch (expression.op) {
    case "number":
      return expression.value;
    case "add": {
      let sum: f64 = 0;
      for (const term of expression.terms) sum += evaluate(term);
      return sum;
    }
    case "multiply": {
      let product: f64 = 1;
      for (const term of expression.terms) product *= evaluate(term);
      return product;
    }
    case "negate":
      return -evaluate(expression.operand[0]!);
  }
}

function print(expression: Expression): string {
  switch (expression.op) {
    case "number":
      return `${expression.value}`;
    case "add":
      return `(${expression.terms.map((term) => print(term)).join(" + ")})`;
    case "multiply":
      return expression.terms.map((term) => print(term)).join(" * ");
    case "negate":
      return `-${print(expression.operand[0]!)}`;
  }
}

const sample: Expression = {
  op: "multiply",
  terms: [{ op: "add", terms: [num(1), num(2.5)] }, { op: "negate", operand: [num(4)] }],
};

export function case_evaluate(): f64 {
  return evaluate(sample);
}

export function case_print(): string {
  return print(sample);
}

type State =
  | { phase: "idle" }
  | { phase: "loading"; progress: i32 }
  | { phase: "ready"; items: string[] }
  | { phase: "failed"; reason: string };

type Action = { type: "start" } | { type: "progress"; by: i32 } | { type: "fail"; reason: string };

function reduce(state: State, action: Action): State {
  switch (action.type) {
    case "start":
      return { phase: "loading", progress: 0 };
    case "progress": {
      if (state.phase !== "loading") return state;
      const progress: i32 = state.progress + action.by;
      return progress >= 100 ? { phase: "ready", items: ["done"] } : { phase: "loading", progress };
    }
    case "fail":
      return { phase: "failed", reason: action.reason };
  }
}

export function case_state_machine(): State[] {
  const actions: Action[] = [
    { type: "progress", by: 5 },
    { type: "start" },
    { type: "progress", by: 40 },
    { type: "progress", by: 60 },
    { type: "fail", reason: "disk" },
  ];
  const seen: State[] = [];
  let state: State = { phase: "idle" };
  for (const action of actions) {
    state = reduce(state, action);
    seen.push(state);
  }
  return seen;
}

type Token = { kind: "number"; value: i32 } | { kind: "symbol"; text: string };

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let pending: i32 = -1;
  for (const character of source) {
    if (character >= "0" && character <= "9") {
      const digit: i32 = character.charCodeAt(0) - 48;
      pending = pending < 0 ? digit : pending * 10 + digit;
      continue;
    }
    if (pending >= 0) tokens.push({ kind: "number", value: pending });
    pending = -1;
    if (character !== " ") tokens.push({ kind: "symbol", text: character });
  }
  if (pending >= 0) tokens.push({ kind: "number", value: pending });
  return tokens;
}

export function case_tokenize(): Token[] {
  return tokenize("12 + (3)");
}

export function case_reverse_polish(): i32 {
  const stack: i32[] = [];
  for (const token of tokenize("3 4 + 2 * 7 -")) {
    if (token.kind === "number") {
      stack.push(token.value);
      continue;
    }
    const right = stack.pop() ?? 0;
    const left = stack.pop() ?? 0;
    switch (token.text) {
      case "+":
        stack.push(left + right);
        break;
      case "-":
        stack.push(left - right);
        break;
      case "*":
        stack.push(left * right);
        break;
    }
  }
  return stack[0] ?? 0;
}
