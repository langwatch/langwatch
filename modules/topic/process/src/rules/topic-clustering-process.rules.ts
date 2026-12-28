import { dailySlotMinuteOf } from "@langwatch/monitor-contract";
import { Temporal, toDate } from "@langwatch/time";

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

/**
 * `20260717T093000` — the scheduled run identity, from the instant the wake actually started
 * the run (second precision). The instant — not just the UTC date — must be part of the
 * identity.
 */
export function runIdForSlot(slotMs: number): string {
  return toDate(Temporal.Instant.fromEpochMilliseconds(slotMs))
    .toISOString()
    .slice(0, 19)
    .replace(/[-:]/g, "");
}

/** Traces younger than this at a run's start wait for the next run, so their input has landed. */
export const TOPIC_CLUSTERING_TRACE_SETTLE_MS = 60 * 60 * 1000;

/** A run reads the traces that occurred after the last finished run and settled before it began. */
export function runWindowFor({
  clusteredThroughMs,
  startedAtMs,
}: {
  clusteredThroughMs: number | null;
  startedAtMs: number;
}): { sinceMs: number | null; untilMs: number } {
  return { sinceMs: clusteredThroughMs, untilMs: startedAtMs - TOPIC_CLUSTERING_TRACE_SETTLE_MS };
}

/** A walk that ended unconfigured, gate-skipped or suspended leaves its window open. */
export function walkClusteredItsWindow(skippedReason: string | null | undefined): boolean {
  return (
    skippedReason !== "not_configured" &&
    skippedReason !== "recently_clustered" &&
    skippedReason !== "organization_suspended"
  );
}
