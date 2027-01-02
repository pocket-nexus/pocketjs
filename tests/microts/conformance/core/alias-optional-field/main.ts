// After a presence test a local can name the object in an optional field.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Profile {
  name: string;
  address?: { city: string; visits: i32 };
  tags?: string[];
}

const full = (): Profile => ({ name: "ada", address: { city: "Rome", visits: 1 }, tags: ["a"] });
const bare = (): Profile => ({ name: "bob" });

export function case_compare_with_undefined(): Profile[] {
  const visit = (profile: Profile): void => {
    const address = profile.address;
    if (address !== undefined) address.visits += 1;
  };
  const ada = full();
  const bob = bare();
  visit(ada);
  visit(bob);
  return [ada, bob];
}

export function case_truthiness(): Profile {
  const profile = full();
  const address = profile.address;
  if (address) {
    address.city = "Oslo";
    address.visits = 0;
  }
  return profile;
}

export function case_array_field(): Profile {
  const profile = full();
  const tags = profile.tags;
  if (tags !== undefined) tags.push("b");
  return profile;
}

export function case_early_return(): i32[] {
  const count = (profile: Profile): i32 => {
    const address = profile.address;
    if (address === undefined) return -1;
    address.visits *= 2;
    return profile.address?.visits ?? 0;
  };
  const profile = full();
  const first = count(profile);
  return [first, count(profile)];
}

export function case_asserted(): Profile {
  const profile = full();
  const address = profile.address!;
  address.city += "!";
  return profile;
}

export function case_optional_chain_call(): Profile[] {
  const ada = full();
  const bob = bare();
  ada.tags?.push("c");
  bob.tags?.push("c");
  return [ada, bob];
}

export function case_optional_element(): i32[] {
  const rows: i32[][] = [[1], [2]];
  rows[1]?.push(3);
  rows[2]?.push(4);
  return rows.flat();
}
