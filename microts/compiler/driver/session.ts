import { bug } from "../support/assert.ts";
import { Diagnostics } from "../support/diag.ts";
import { SourceMap } from "../support/span.ts";
import { readAppConfig, type AppConfig, type AppConfigInput } from "./app-config.ts";
import type { ForceName } from "./force.ts";
import { completeOptions, validateOptions, type CompileOptions } from "./options.ts";
import type { SourceHost } from "./source-host.ts";

/**
 * Names one table of a session. A module declares a key for the table it owns and
 * exports it; the table itself lives in the session.
 */
export interface TableKey<T> {
  readonly id: symbol;
  readonly name: string;
  /** Builds the table on first use. A key without it is filled by `Session.provide`. */
  readonly create?: (session: Session) => T;
}

export function tableKey<T>(name: string, create?: (session: Session) => T): TableKey<T> {
  return { id: Symbol(name), name, ...(create !== undefined ? { create } : {}) };
}

export interface SessionInput {
  readonly app: AppConfigInput;
  readonly host: SourceHost;
  readonly options?: Partial<CompileOptions>;
  /** The files of an earlier session, for an entry of the TypeScript program that session created. */
  readonly sources?: SourceMap;
}

/**
 * The state of one compilation. Two sessions share nothing but the SourceMap one of them
 * gives to the other. Constructing a session validates its configuration; problems are in
 * `diagnostics`, and a pipeline does not start on a session that has errors.
 */
export class Session {
  readonly options: CompileOptions;
  readonly app: AppConfig;
  readonly host: SourceHost;
  readonly sources: SourceMap;
  readonly diagnostics = new Diagnostics();
  private readonly tables = new Map<symbol, unknown>();
  /** Keys whose `create` is running; used to detect a cycle. */
  private readonly creating = new Set<symbol>();

  constructor(input: SessionInput) {
    this.options = completeOptions(input.options);
    this.host = input.host;
    validateOptions(this.options, this.diagnostics);
    this.app = readAppConfig(input.app, this.host, this.diagnostics);
    this.sources = input.sources ?? new SourceMap({ root: this.app.rootDir });
  }

  /** Whether a test forces the form. Every stage that has the choice asks here, with the name written out. */
  isForced(name: ForceName): boolean {
    return this.options.force.has(name);
  }

  /** The table of a key. Creates it when the key has a factory. */
  table<T>(key: TableKey<T>): T {
    if (!this.tables.has(key.id)) {
      if (key.create === undefined) bug(`session table "${key.name}" was read before it was provided`);
      if (this.creating.has(key.id)) bug(`session table "${key.name}" reads itself while it is created`);
      this.creating.add(key.id);
      try {
        this.provide(key, key.create(this));
      } finally {
        this.creating.delete(key.id);
      }
    }
    // Only `provide` writes the map, and it stores a T under a TableKey<T>.
    return this.tables.get(key.id) as T;
  }

  /** Stores a table that is the result of a computation with further inputs. Once per key. */
  provide<T>(key: TableKey<T>, value: T): void {
    if (this.tables.has(key.id)) bug(`session table "${key.name}" was provided twice`);
    this.tables.set(key.id, value);
  }

  hasTable<T>(key: TableKey<T>): boolean {
    return this.tables.has(key.id);
  }
}
