import type { i32 } from "@pocketjs/framework/solid/std";

class Queue<T> {
  private items: T[] = [];

  constructor(private readonly limit: i32) {}

  offer(item: T): boolean {
    if (this.items.length >= this.limit) return false;
    this.items.push(item);
    return true;
  }

  take(): T | undefined {
    return this.items.shift();
  }

  size(): i32 {
    return this.items.length;
  }
}

export function case_numbers(): (i32 | undefined)[] {
  const queue = new Queue<i32>(2);
  queue.offer(1);
  queue.offer(2);
  queue.offer(3);
  return [queue.size(), queue.take(), queue.take(), queue.take()];
}

export function case_strings(): string {
  const queue = new Queue<string>(5);
  queue.offer("a");
  queue.offer("b");
  let text = "";
  while (queue.size() > 0) text += queue.take() ?? "";
  return text;
}

export function case_objects(): string {
  const queue = new Queue<{ id: i32; tags: string[] }>(1);
  const accepted = queue.offer({ id: 4, tags: ["x", "y"] });
  const job = queue.take();
  return `${accepted} ${job?.id} ${job?.tags.length}`;
}
