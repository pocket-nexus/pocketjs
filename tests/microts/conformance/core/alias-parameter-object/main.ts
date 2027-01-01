// A parameter names the object of the caller, through any number of calls.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Stats {
  hp: i32;
  buffs: string[];
}

interface Hero {
  name: string;
  stats: Stats;
  allies: Hero[];
}

const hero = (name: string): Hero => ({ name, stats: { hp: 10, buffs: [] }, allies: [] });

function damage(stats: Stats, amount: i32): void {
  stats.hp -= amount;
}

function attack(target: Hero, amount: i32): void {
  damage(target.stats, amount);
  target.stats.buffs.push(`hit ${amount}`);
}

function attackAll(targets: Hero[], amount: i32): void {
  for (const target of targets) attack(target, amount);
}

export function case_one_call(): Hero {
  const ada = hero("ada");
  damage(ada.stats, 3);
  return ada;
}

export function case_two_calls(): Hero {
  const ada = hero("ada");
  attack(ada, 4);
  attack(ada, 1);
  return ada;
}

export function case_three_calls(): i32[] {
  const team: Hero[] = [hero("a"), hero("b")];
  attack(team[1]!, 2);
  attackAll(team, 1);
  return team.map((member) => member.stats.hp);
}

function heal(target: Hero, amount: i32): i32 {
  target.stats.hp += amount;
  let healed: i32 = 1;
  for (const ally of target.allies) healed += heal(ally, amount - 1);
  return healed;
}

export function case_recursion(): Hero {
  const leader = hero("leader");
  leader.allies.push(hero("left"));
  leader.allies.push(hero("right"));
  leader.allies[0]!.allies.push(hero("leaf"));
  leader.stats.hp = heal(leader, 5) * 100 + leader.stats.hp;
  return leader;
}

export function case_alias_in_the_callee(): Hero {
  const poison = (target: Hero): void => {
    const stats = target.stats;
    stats.hp = 1;
    stats.buffs.push("poison");
  };
  const ada = hero("ada");
  poison(ada);
  return ada;
}

export function case_replaced_field(): Hero {
  const reset = (target: Hero): void => {
    target.stats = { hp: 99, buffs: ["new"] };
  };
  const ada = hero("ada");
  attack(ada, 1);
  reset(ada);
  return ada;
}

export function case_argument_is_an_alias(): i32 {
  const team: Hero[] = [hero("a"), hero("b")];
  const second = team[1]!;
  attack(second, 6);
  return team[1]!.stats.hp;
}

export function case_read_and_written_parameters(): Hero[] {
  const share = (from: Hero, to: Hero): void => {
    to.stats.hp += from.stats.hp;
    to.stats.buffs.push(from.name);
  };
  const a = hero("a");
  const b = hero("b");
  share(a, b);
  share(b, a);
  return [a, b];
}
