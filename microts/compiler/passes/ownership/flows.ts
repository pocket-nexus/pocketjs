// The answers about one body, kept from one part of the pass to the next while nothing changes.

import type { Body, OwnershipContext } from "./context.ts";
import type { CallEffects } from "./effects.ts";
import { Flow } from "./flow.ts";

export class Flows {
  private known: Flow | null = null;

  constructor(
    private readonly cx: OwnershipContext,
    private readonly body: Body,
    private readonly effects: CallEffects,
  ) {}

  /** For the body as it is. */
  get now(): Flow {
    return (this.known ??= new Flow(this.cx, this.body, this.effects));
  }

  /** What rewrites the body, or the binding of a local, says so afterwards. */
  changed(): void {
    this.known = null;
  }
}
