/** The window, retention and sent length of a trace read (ADR-202, amendment 2026-12-01). */
import {
  STAFF_ACCESS_TRACE_LIMITS,
  StaffFunctionBadInputError,
  StaffTraceQueryRefusedError,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import type { Instant } from "@langwatch/time";

import { isoOfMs } from "../../../rules/staff-access-function.rules.ts";

const LIMITS = STAFF_ACCESS_TRACE_LIMITS;
/** The address beside the query: its path and the other parameters. */
const SENT_BESIDE_QUERY = 200;

type SearchInput = StaffAccessFunctionInput<"org.traces" | "platform.traces">;
type Coverage = StaffAccessFunctionOutput<"org.traces">["coverage"];
export type Window = Readonly<{ startSeconds: number; endSeconds: number }>;

/** @throws {StaffTraceQueryRefusedError} for a query too long to send as an address */
export function sentOf(q: string): string {
  const length = new URLSearchParams({ q }).toString().length + SENT_BESIDE_QUERY;
  if (length <= LIMITS.maxSentLength) return q;
  throw new StaffTraceQueryRefusedError({
    reason: "it is too long to send, so write fewer selectors or pass a projectId",
  });
}

export function retentionOf(at: Instant): Window {
  const endSeconds = Math.ceil(at.epochMilliseconds / 1000);
  return { startSeconds: endSeconds - LIMITS.retentionHours * 60 * 60, endSeconds };
}

/** @throws {StaffFunctionBadInputError} when it ends before it starts or spans over the limit */
export function windowOf({
  input,
  at,
  maxSeconds = LIMITS.maxWindowSeconds,
}: {
  input: SearchInput;
  at: Instant;
  maxSeconds?: number;
}): Window {
  const endSeconds = input.end ?? Math.ceil(at.epochMilliseconds / 1000);
  const startSeconds = input.start ?? endSeconds - LIMITS.defaultWindowSeconds;
  if (endSeconds <= startSeconds) {
    throw new StaffFunctionBadInputError({ issues: ["end must be after start"] });
  }
  if (endSeconds - startSeconds > maxSeconds) {
    throw new StaffFunctionBadInputError({
      issues: [`the window spans at most ${maxSeconds / 3600} hours`],
    });
  }
  return { startSeconds, endSeconds };
}

export function coverageOf({ window, at }: { window?: Window | undefined; at: Instant }): Coverage {
  const kept = { retentionHours: LIMITS.retentionHours, capped: false, unreadableSpans: 0 };
  if (!window) return { from: null, until: null, state: "covered", ...kept };
  const oldest = at.epochMilliseconds / 1000 - LIMITS.retentionHours * 60 * 60;
  const started = window.startSeconds < oldest ? "partly_expired" : "covered";
  return {
    from: isoOfMs(window.startSeconds * 1000),
    until: isoOfMs(window.endSeconds * 1000),
    state: window.endSeconds <= oldest ? "expired" : started,
    ...kept,
  };
}

export const isExpired = (coverage: Coverage): boolean => coverage.state === "expired";
