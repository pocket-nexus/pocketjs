// The parameter is an interface with a method, and the argument is a class instance.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Describable {
  describe(): string;
}


class Cat implements Describable {
  constructor(private readonly lives: i32) {}

  describe(): string {
    return `cat ${this.lives}`;
  }
}

const announce = (subject: Describable): string => `a ${subject.describe()}`;

export function case_argument(): string {
  return announce(new Cat(9)); // @error MT2004
}
