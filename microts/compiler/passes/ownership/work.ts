/**
 * Counts what the ownership pass does, so that a test can tell time that grows with the
 * size of a body from time that grows with its square on any machine. A step is one
 * statement, access, reference or entry of a table that is looked at; each part of the
 * pass that goes over such a list counts the length of it.
 */
export class Work {
  steps = 0;

  count(steps: number): void {
    this.steps += steps;
  }
}
