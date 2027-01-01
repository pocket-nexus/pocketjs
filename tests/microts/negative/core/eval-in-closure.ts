// The call is in a stored function.
const actions: ((code: string) => void)[] = [
  (code) => {
    eval(code); // @error MT2001 "eval"
  },
];

export function case_stored_function(): string {
  for (const action of actions) action("0");
  return "done";
}
