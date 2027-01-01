import type { i32 } from "@pocketjs/framework/solid/std";

interface Profile {
  name: string;
  age?: i32;
  address?: { city: string; zip?: string };
}

const full: Profile = { name: "ada", age: 36, address: { city: "London", zip: "N1" } };
const bare: Profile = { name: "bob" };

export function case_absent_is_omitted(): Profile[] {
  return [full, bare];
}

export function case_read(): (i32 | undefined)[] {
  return [full.age, bare.age];
}

export function case_default(): i32[] {
  return [full.age ?? 18, bare.age ?? 18];
}

export function case_presence(): boolean[] {
  return [full.age !== undefined, bare.age !== undefined, bare.address === undefined];
}

export function case_narrowed(): string[] {
  const describe = (profile: Profile): string => {
    if (profile.age === undefined) return `${profile.name}?`;
    const next: i32 = profile.age + 1;
    return `${profile.name} ${next}`;
  };
  return [describe(full), describe(bare)];
}

export function case_chain(): (string | undefined)[] {
  return [full.address?.city, full.address?.zip, bare.address?.city];
}

export function case_assign_later(): Profile {
  const profile: Profile = { name: "cy" };
  profile.age = 1;
  profile.address = { city: "Oslo" };
  return profile;
}

export function case_remove(): Profile {
  const profile: Profile = { name: "di", age: 4 };
  profile.age = undefined;
  return profile;
}

export function case_explicit_undefined(): Profile {
  return { name: "ed", age: undefined };
}

export function case_from_condition(): Profile[] {
  const make = (name: string, known: boolean): Profile => ({ name, age: known ? 50 : undefined });
  return [make("a", true), make("b", false)];
}

export function case_write_inside_optional(): Profile {
  const profile: Profile = { name: "fa", address: { city: "Rome" } };
  if (profile.address !== undefined) profile.address.zip = "00100";
  return profile;
}
