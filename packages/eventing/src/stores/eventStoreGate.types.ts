import type { Event } from "../domain/types.ts";

/**
 * Stands between a command's events and the store: calls `store` with the events it admits, or not
 * at all, and may act once they are stored. An event left out is never stored nor dispatched. A
 * throw fails the command, which is retried.
 */
export type EventStoreGate<EventType extends Event = Event> = (params: {
  tenantId: string;
  events: readonly EventType[];
  store: (admitted: readonly EventType[]) => Promise<void>;
}) => Promise<void>;
