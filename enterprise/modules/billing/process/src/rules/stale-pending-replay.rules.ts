// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * Whether a pending meter total may be replayed under its identifier (ADR-201, pending totals).
 * Stripe drops a repeat identifier for 24 hours only, so an older replay is checked against the
 * meter's own summary for the minutes the cut-off send could have landed in.
 */

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;

/** How long Stripe remembers a meter event identifier. */
export const METER_IDENTIFIER_WINDOW_MS = 24 * MS_PER_HOUR;

/** A replay younger than this still reaches Stripe's memory of the identifier, with an hour spare. */
export const PENDING_REPLAY_SAFE_MS = METER_IDENTIFIER_WINDOW_MS - MS_PER_HOUR;

/** Minutes after the last write a send could still carry as its timestamp. */
const SEND_WINDOW_SLACK_MINUTES = 2;

/** Values within this of each other are the same send; meter values are fixed-place decimals. */
const SAME_VALUE_TOLERANCE = 1e-9;

export type PendingReplayCheck =
  | { kind: "fresh" }
  | { kind: "stale"; startTimeSec: number; endTimeSec: number }
  | { kind: "unknown" };

/**
 * Fresh when the pending total is young enough to replay under its identifier; stale with the
 * minute-aligned window its send could be dated in; unknown when it is old and has no start.
 */
export function checkPendingReplay({
  pendingSinceMs,
  lastWriteMs,
  nowMs,
}: {
  pendingSinceMs: number | null;
  lastWriteMs: number;
  nowMs: number;
}): PendingReplayCheck {
  const ageMs = nowMs - (pendingSinceMs ?? lastWriteMs);
  if (ageMs < PENDING_REPLAY_SAFE_MS) return { kind: "fresh" };
  if (pendingSinceMs === null) return { kind: "unknown" };
  const startMinute = Math.floor(pendingSinceMs / MS_PER_MINUTE);
  const endMinute = Math.floor(lastWriteMs / MS_PER_MINUTE) + SEND_WINDOW_SLACK_MINUTES;
  return { kind: "stale", startTimeSec: startMinute * 60, endTimeSec: endMinute * 60 };
}

export type StalePendingVerdict = "replay" | "landed" | "hold";

/**
 * What the meter's summary over the send window says about a stale pending send: nothing there
 * means Stripe never took it, exactly its value means it did, anything else is not this send alone.
 */
export function settleStalePending({
  meteredValue,
  pendingValue,
}: {
  meteredValue: number;
  pendingValue: number;
}): StalePendingVerdict {
  if (Math.abs(meteredValue) <= SAME_VALUE_TOLERANCE) return "replay";
  const tolerance = SAME_VALUE_TOLERANCE * Math.max(1, Math.abs(pendingValue));
  if (Math.abs(meteredValue - pendingValue) <= tolerance) return "landed";
  return "hold";
}
