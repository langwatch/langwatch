// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { NurturingSignal } from "@langwatch/enterprise-nurturing-contract";
import { Temporal } from "@langwatch/time";

const DAY_SECONDS = 24 * 60 * 60;

/** How long a delivered signal is remembered against a redelivered source event. */
export const DELIVERED_WINDOW_SECONDS = 7 * DAY_SECONDS;

/** How long an unconfirmed claim holds, so a crash before the send only delays it. */
export const UNCONFIRMED_WINDOW_SECONDS = 60 * 60;

/** Whether a signal's claims are short until its send went, then held for their window. */
export function isConfirmedAfterSend(signal: NurturingSignal): boolean {
  return signal.kind === "key_budget_threshold";
}

export type NurturingDeliveredWindow = { kind: "expires"; seconds: number } | { kind: "never" };

/**
 * How long a signal's delivered claim is held. Gateway records a key budget's
 * crossing again on every debit over the line, so its claim outlasts the period (a day spare).
 */
export function deliveredWindowSecondsOf({
  signal,
  nowMs,
}: Readonly<{ signal: NurturingSignal; nowMs: number }>): NurturingDeliveredWindow {
  const standard = { kind: "expires", seconds: DELIVERED_WINDOW_SECONDS } as const;
  if (signal.kind !== "key_budget_threshold") return standard;
  if (signal.periodEnd === undefined) return standard;
  if (signal.periodEnd === null) return { kind: "never" };
  const endMs = Temporal.Instant.from(signal.periodEnd).epochMilliseconds;
  const untilAfterEnd = Math.ceil((endMs - nowMs) / 1000) + DAY_SECONDS;
  return { kind: "expires", seconds: Math.max(DELIVERED_WINDOW_SECONDS, untilAfterEnd) };
}
