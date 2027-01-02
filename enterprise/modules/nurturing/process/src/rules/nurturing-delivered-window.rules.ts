// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { NurturingSignal } from "@langwatch/enterprise-nurturing-contract";
import { Temporal } from "@langwatch/time";

const DAY_SECONDS = 24 * 60 * 60;

/** How long a delivered signal is remembered against a redelivered source event. */
export const DELIVERED_WINDOW_SECONDS = 7 * DAY_SECONDS;

/** How long an unconfirmed claim holds, so a crash before the send only delays it. */
export const UNCONFIRMED_WINDOW_SECONDS = 60 * 60;

/**
 * How long an Accept's claims hold until its replay went. Under the queue's 300s crash window, so
 * a dead job's redelivery finds them lapsed; a live one past it overlaps under the same message ids.
 */
export const ACCEPT_LEASE_SECONDS = 120;

/** Whether a signal's claims are short until its send went, then held for their window. */
export function isConfirmedAfterSend(signal: NurturingSignal): boolean {
  return signal.kind === "key_budget_threshold";
}

/** Sends awaited and retried: a crash between their claim and their send must not spend it. */
const AWAITED_SEND_KINDS: ReadonlySet<NurturingSignal["kind"]> = new Set([
  "first_trace_integrated",
  "coding_agent_first_session",
  "invite_accepted",
  "sso_auto_added",
]);

/** Whether a signal's Customer.io send is awaited: a failed one gives back its claim and fails. */
export function isAwaitedSend(signal: NurturingSignal): boolean {
  return AWAITED_SEND_KINDS.has(signal.kind);
}

/**
 * A claim held short until its send confirms it, held short and given back once its send went, or
 * held for its whole window from the start.
 */
export type NurturingDeliveredLease =
  | { kind: "until_sent"; seconds: number }
  | { kind: "while_sending"; seconds: number }
  | { kind: "window" };

/** How a signal's delivered claim is held before its send went. */
export function deliveredLeaseOf(signal: NurturingSignal): NurturingDeliveredLease {
  if (isConfirmedAfterSend(signal) || isAwaitedSend(signal)) {
    return { kind: "until_sent", seconds: UNCONFIRMED_WINDOW_SECONDS };
  }
  // The held mark stops a repeat; a kept claim would drop the Accept of a person held again.
  if (signal.kind === "signup_accepted") {
    return { kind: "while_sending", seconds: ACCEPT_LEASE_SECONDS };
  }
  return { kind: "window" };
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
