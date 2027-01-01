import { FOLLOW_UP_DATASET_COLUMNS } from "@langwatch/automation-contract";
import type { Monitor } from "@langwatch/monitor-contract";
import type { Instant } from "@langwatch/time";

/**
 * Where the online evaluation a trigger follows up on stands: no evaluation named, running,
 * paused (by hand, by its error rate or until its daily cap resets), or gone.
 * Spec: specs/trigger-follow-up-lifecycle.feature.
 */
export type FollowUpMonitorState = "none" | "live" | "paused" | "missing";

/**
 * A stored monitor's state; paused is derived from its row, never stored on the trigger. A spent
 * daily cap pauses every follow-up but a batch alert, which reports the batch it stopped (ADR-263).
 */
export function deriveFollowUpMonitorState({
  monitor,
  now,
  capPauses = true,
}: {
  monitor: Pick<Monitor, "enabled" | "cappedUntil"> | undefined;
  now: Instant;
  capPauses?: boolean;
}): FollowUpMonitorState {
  if (!monitor) return "missing";
  if (!monitor.enabled) return "paused";
  if (!capPauses) return "live";
  const cappedUntil = monitor.cappedUntil?.getTime();
  if (cappedUntil !== undefined && cappedUntil > now.epochMilliseconds) return "paused";
  return "live";
}

const selecting = (columns: readonly string[]) => `SELECT ${columns.join(", ")} FROM evaluations `;

/**
 * The statement an "Add to dataset" follow-up writes, less the reason: what it still reads where
 * the project hides trace output. Any other statement keeps its own columns.
 */
export function withoutReason(query: string): string {
  const written = selecting(FOLLOW_UP_DATASET_COLUMNS);
  if (!query.startsWith(written)) return query;
  const kept = FOLLOW_UP_DATASET_COLUMNS.filter((column) => column !== "Reason");
  return `${selecting(kept)}${query.slice(written.length)}`;
}
