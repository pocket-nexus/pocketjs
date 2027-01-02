import type { i32 } from "@pocketjs/framework/solid/std";

interface User {
  id: i32;
  name: string;
  email: string;
}

type Patch = Partial<Omit<User, "id">>;
type Identity = Pick<User, "id" | "name">;
type Tagged = User & { tags: string[] };

const user: User = { id: 1, name: "ada", email: "a@b" };

export function case_partial(): User[] {
  const apply = (target: User, patch: Patch): User => ({
    ...target,
    name: patch.name ?? target.name,
    email: patch.email ?? target.email,
  });
  return [apply(user, { name: "eve" }), apply(user, {}), apply(user, { name: "x", email: "y" })];
}

export function case_pick(): Identity {
  return { id: user.id, name: user.name };
}

export function case_omit(): Omit<User, "email"> {
  const rest: Omit<User, "email"> = { id: 2, name: "bob" };
  return rest;
}

export function case_intersection(): Tagged {
  return { ...user, tags: ["admin"] };
}

export function case_readonly(): i32 {
  const sum = (values: Readonly<{ a: i32; b: i32 }>): i32 => values.a + values.b;
  return sum({ a: 1, b: 2 });
}

export function case_required(): Required<Patch> {
  return { name: "n", email: "e" };
}

export function case_indexed_access_type(): User["name"] {
  const name: User["name"] = user.name;
  return name;
}

export function case_extended_interface(): string {
  interface Admin extends User {
    level: i32;
  }
  const admin: Admin = { ...user, level: 3 };
  return `${admin.name} ${admin.level}`;
}
