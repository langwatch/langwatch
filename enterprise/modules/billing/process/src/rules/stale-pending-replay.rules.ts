// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * Whether a pending meter total may be replayed under its identifier (ADR-201, pending totals).
 * Stripe drops a repeat identifier for 24 hours only, and nothing it reports names one send.
 */

const MS_PER_HOUR = 3_600_000;

/** How long Stripe remembers a meter event identifier. */
export const METER_IDENTIFIER_WINDOW_MS = 24 * MS_PER_HOUR;

/** A replay younger than this still reaches Stripe's memory of the identifier, with an hour spare. */
export const PENDING_REPLAY_SAFE_MS = METER_IDENTIFIER_WINDOW_MS - MS_PER_HOUR;

export type PendingReplayVerdict = "replay" | "hold";

/**
 * Replay while the pending total was first written less than the safe age ago; hold one older, or
 * one with no recorded start, since a repeat could then be charged again.
 */
export function checkPendingReplay({
  pendingSinceMs,
  nowMs,
}: {
  pendingSinceMs: number | null;
  nowMs: number;
}): PendingReplayVerdict {
  if (pendingSinceMs === null) return "hold";
  return nowMs - pendingSinceMs < PENDING_REPLAY_SAFE_MS ? "replay" : "hold";
}
