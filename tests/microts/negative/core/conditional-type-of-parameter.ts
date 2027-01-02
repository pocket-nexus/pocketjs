// The type of a local depends on a type parameter through a condition.
type Shown<T> = T extends string ? "text" : "other";

const name = <T>(value: T, shown: Shown<T>): string => { // @error MT1040
  return `${shown}`;
};

export function case_name(): string {
  return name("a", "text");
}
