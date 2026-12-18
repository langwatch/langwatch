import type { Monitor } from "@langwatch/monitor-contract";
import type { Instant } from "@langwatch/time";

/**
 * Where the online evaluation a trigger follows up on stands: no evaluation named, running,
 * paused (by hand, by its error rate or until its daily cap resets), or gone.
 * Spec: specs/trigger-follow-up-lifecycle.feature.
 */
export type FollowUpMonitorState = "none" | "live" | "paused" | "missing";

/** A stored monitor's state; paused is derived from its row, never stored on the trigger. */
export function deriveFollowUpMonitorState({
  monitor,
  now,
}: {
  monitor: Pick<Monitor, "enabled" | "cappedUntil"> | undefined;
  now: Instant;
}): FollowUpMonitorState {
  if (!monitor) return "missing";
  if (!monitor.enabled) return "paused";
  const cappedUntil = monitor.cappedUntil?.getTime();
  if (cappedUntil !== undefined && cappedUntil > now.epochMilliseconds) return "paused";
  return "live";
}
