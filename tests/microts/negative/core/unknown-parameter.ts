// A value of type unknown has no representation, even when its type is tested.
function describe(value: unknown): string { // @error MT1031
  return typeof value === "string" ? value : "?";
}

export function case_parameter(): string {
  return describe("a");
}
