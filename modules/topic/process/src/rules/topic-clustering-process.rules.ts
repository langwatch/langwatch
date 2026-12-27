import { dailySlotMinuteOf } from "@langwatch/monitor-contract";
import { Temporal } from "@langwatch/time";

export const TOPIC_CLUSTERING_PROCESS_NAME = "topicClustering" as const;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The project's stable minute of the UTC day, in milliseconds (ADR-051 §"On wake"). */
function dailySlotOffsetMs(projectId: string): number {
  return dailySlotMinuteOf(projectId) * 60 * 1000;
}

/** The project's daily slot as a five-field cron in UTC, such as `37 14 * * *`. */
export function dailySlotCron(projectId: string): string {
  const minuteOfDay = dailySlotMinuteOf(projectId);
  return `${minuteOfDay % 60} ${Math.floor(minuteOfDay / 60)} * * *`;
}

/** The next occurrence of the project's daily slot strictly after `afterMs`. */
export function nextDailySlot({
  projectId,
  afterMs,
}: {
  projectId: string;
  afterMs: number;
}): number {
  const dayStart = Temporal.Instant.fromEpochMilliseconds(afterMs)
    .toZonedDateTimeISO("UTC")
    .startOfDay().epochMilliseconds;
  const candidate = dayStart + dailySlotOffsetMs(projectId);
  return candidate > afterMs ? candidate : candidate + DAY_MS;
}
