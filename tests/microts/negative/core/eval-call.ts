// The program is compiled before it runs, so text cannot be evaluated.
export function case_statement(): string {
  eval("1 + 1"); // @error MT2001 "eval"
  return "done";
}
