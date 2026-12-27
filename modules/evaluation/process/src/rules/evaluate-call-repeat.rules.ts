/**
 * How a resend of a plain JSON evaluate call is told apart, and how long its late judge is waited
 * for. @see ../../../specs/evaluate-door-failure-modes.feature
 */
import { createHash } from "node:crypto";

/** How long a plain JSON caller waits: under the edge proxy's 100 s cut, so it gets a named 504. */
export const PLAIN_JSON_WAIT_MS = 95_000;

/** A late judge's mark lives this long unless its holder renews it: a dead pod's ends soon. */
export const LATE_CALL_MARK_TTL_MS = 15_000;

/** How often a running late judge renews its mark. */
export const LATE_CALL_RENEW_MS = 5_000;

/** How long a late judge's answer waits for a resend: past any SDK's retry backoff. */
export const LATE_CALL_ANSWER_TTL_MS = 2 * 60_000;

/** How often a resend looks for the late judge's answer. */
export const LATE_CALL_POLL_MS = 1_000;

/** The longest a read or write of the marks may take; a stalled store reads as no mark. */
export const LATE_CALL_STORE_WAIT_MS = 1_000;

/** Larger bodies are not tracked: hashing them would hold up the pod's event loop. */
export const LATE_CALL_MAX_BODY_BYTES = 1_000_000;

/** Deeper bodies are not tracked: their key is computed by recursion, which would overflow. */
export const LATE_CALL_MAX_BODY_DEPTH = 100;

/** Whether a call's resends are told apart: a body of declared, bounded size and depth. */
export function tracksLateCall({
  bodyBytes,
  body,
}: Readonly<{ bodyBytes?: number | undefined; body: unknown }>): boolean {
  return (
    bodyBytes !== undefined &&
    bodyBytes <= LATE_CALL_MAX_BODY_BYTES &&
    nestsWithin({ value: body, depth: LATE_CALL_MAX_BODY_DEPTH })
  );
}

/** Walked with a stack of its own, so the check itself never overflows. */
function nestsWithin({ value, depth }: Readonly<{ value: unknown; depth: number }>): boolean {
  const pending: { node: unknown; level: number }[] = [{ node: value, level: 0 }];
  for (let next = pending.pop(); next; next = pending.pop()) {
    if (next.node === null || typeof next.node !== "object") continue;
    if (next.level >= depth) return false;
    for (const child of Object.values(next.node))
      pending.push({ node: child, level: next.level + 1 });
  }
  return true;
}

/** The project, evaluator, guardrail flag and body name one call, whatever its key order. */
export function lateCallKey({
  projectId,
  evaluatorSlug,
  asGuardrail,
  body,
}: Readonly<{
  projectId: string;
  evaluatorSlug: string;
  asGuardrail: boolean;
  body: unknown;
}>): string {
  const canonical = JSON.stringify(canonicalOf({ evaluatorSlug, asGuardrail, body }));
  return `${projectId}:${createHash("sha256").update(canonical).digest("hex")}`;
}

/** Keys sorted by code unit, a total order: `localeCompare` ties distinct keys. */
function canonicalOf(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalOf);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([left], [right]) => codeUnitOrder(left, right))
      .map(([key, child]) => [key, canonicalOf(child)]),
  );
}

function codeUnitOrder(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * Whether a late judge's answer may be handed to a resend: only a verdict its evaluator reached.
 * A skip or an error is judged again, so a guardrail never passes on a judge that did not judge.
 */
export function keepsLateAnswer(answer: Readonly<{ status: number; body: string }>): boolean {
  return answer.status === 200 && statusOf(answer.body) === "processed";
}

function statusOf(body: string): unknown {
  try {
    const parsed: unknown = JSON.parse(body);
    return typeof parsed === "object" && parsed !== null && "status" in parsed
      ? parsed.status
      : undefined;
  } catch {
    return undefined;
  }
}
