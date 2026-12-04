import type { StreamRestorer } from "./restore";

/** A JSON-like object read from a provider client, typed for safe property reads. */
export type JsonRecord = Record<string, unknown>;

export const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === "object" && value !== null;

/** The object entries of an array field, or none when the field is not an array. */
export const records = (value: unknown): JsonRecord[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

/** One stream restorer per key (a choice, a tool call, a text part), made on first use. */
export class StreamRestorers {
  private readonly store = new Map<string, StreamRestorer>();

  constructor(private readonly make: () => StreamRestorer) {}

  for(key: string): StreamRestorer {
    let restorer = this.store.get(key);
    if (!restorer) {
      restorer = this.make();
      this.store.set(key, restorer);
    }
    return restorer;
  }

  /** The held text for a key, or "" when nothing was streamed under it. */
  flush(key: string): string {
    return this.store.get(key)?.flush() ?? "";
  }

  *flushAll(): Generator<[key: string, held: string]> {
    for (const [key, restorer] of this.store) yield [key, restorer.flush()];
  }
}
