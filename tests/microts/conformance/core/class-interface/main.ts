import type { i32 } from "@pocketjs/framework/solid/std";

interface Describable {
  describe(): string;
}

class Dog implements Describable {
  describe(): string {
    return "dog";
  }
}

class Cat implements Describable {
  constructor(private readonly lives: i32) {}

  describe(): string {
    return `cat ${this.lives}`;
  }
}

const announce = (subject: Describable): string => `a ${subject.describe()}`;

export function case_argument(): string[] {
  return [announce(new Dog()), announce(new Cat(3))];
}

export function case_array_of_implementations(): string[] {
  const animals: Describable[] = [new Dog(), new Cat(9)];
  return animals.map((animal) => animal.describe());
}
