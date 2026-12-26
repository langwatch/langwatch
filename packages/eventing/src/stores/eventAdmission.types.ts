import type { Event } from "../domain/types.ts";

/**
 * Which of a pipeline's events may still be written. Asked before a command's events are stored,
 * and when a queued projection job runs, since the answer can change while the job waits. An event
 * left out is neither stored nor projected; a throw fails the job, which is retried.
 */
export type EventAdmission<EventType extends Event = Event> = (params: {
  tenantId: string;
  events: readonly EventType[];
}) => Promise<readonly EventType[]>;
