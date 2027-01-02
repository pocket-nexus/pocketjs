// An enumeration is used as a table from values to names.
enum Level {
  Low,
  High,
}

export function case_name(): string {
  const level: Level = Level.High;
  return Level[level] ?? "none"; // @error MT2001 "enum"
}
