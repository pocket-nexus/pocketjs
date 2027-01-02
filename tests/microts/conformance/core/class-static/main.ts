import type { i32 } from "@pocketjs/framework/solid/std";

class Ticket {
  static readonly prefix: string = "T-";
  static issued: i32 = 0;

  static next(): Ticket {
    Ticket.issued += 1;
    return new Ticket(Ticket.issued);
  }

  constructor(readonly number: i32) {}

  text(): string {
    return `${Ticket.prefix}${this.number}`;
  }
}

export function case_static_method(): string[] {
  const first = Ticket.next();
  const second = Ticket.next();
  return [first.text(), second.text()];
}

export function case_static_field(): i32 {
  Ticket.issued += 10;
  return Ticket.issued;
}
