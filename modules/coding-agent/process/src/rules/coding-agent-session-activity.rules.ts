import type { CodingAgentSession } from "@langwatch/coding-agent-contract";

/** When the session last did something: its last event, or its start when it has none yet. */
export function sessionLastActivityMs(
  row: Pick<CodingAgentSession, "startedAtMs" | "lastEventOccurredAt">,
): number {
  return Math.max(row.lastEventOccurredAt, row.startedAtMs);
}

/**
 * Whether the session ran at any moment of the window: it started before the window ended and
 * was still active after it began. A session kept open for weeks belongs to every window it
 * worked in, not only to the one it started in.
 */
export function isSessionActiveWithin({
  row,
  window,
}: {
  row: Pick<CodingAgentSession, "startedAtMs" | "lastEventOccurredAt">;
  window: { fromMs: number; toMs: number };
}): boolean {
  return row.startedAtMs <= window.toMs && sessionLastActivityMs(row) >= window.fromMs;
}

/** Most recently active first. */
export function byLastActivityDesc(
  left: Pick<CodingAgentSession, "startedAtMs" | "lastEventOccurredAt">,
  right: Pick<CodingAgentSession, "startedAtMs" | "lastEventOccurredAt">,
): number {
  return sessionLastActivityMs(right) - sessionLastActivityMs(left);
}
