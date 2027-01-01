// The type unknown is the type of a property.
function nameOf(event: { name: string; payload: unknown }): string { // @error MT1031
  return event.name;
}

export function case_field(): string {
  return nameOf({ name: "tick", payload: 1 });
}
