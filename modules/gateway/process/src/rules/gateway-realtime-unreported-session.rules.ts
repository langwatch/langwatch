/**
 * @see ADR-097
 * A session whose usage nothing reported: how it closes, and how many of them a key with a
 * blocking budget may hold. What nothing measured debits no budget, so the count stands in.
 */
import {
  budgetAppliesToProvider,
  effectiveBudgetPeriod,
  type GatewayRealtimeSession,
  type GatewayResolvedBudget,
} from "@langwatch/gateway-contract";
import { Temporal, type Instant } from "@langwatch/time";

import { REALTIME_SETTLED_KINDS } from "./gateway-realtime-session-metering.rules.ts";

/** Why a session closed with its cost unknown. */
export const REALTIME_UNREPORTED_CLOSE_REASONS = {
  silent: "cost unknown: no usage report arrived",
  closed: "cost unknown: closed without a usage report",
} as const;
/** What a session closed by the window rather than by a report says it closed for. */
export const REALTIME_EXPIRY_CLOSE_REASON =
  "no vendor report arrived within the longest possible call";
/** What an unreported session says once a report has arrived for it. */
export const REALTIME_LATE_REPORT_CLOSE_REASON = "usage reported after the session closed";
/** The close reasons a session still takes usage reports under. */
export const REALTIME_REPORTABLE_CLOSE_REASONS: readonly string[] = [
  ...Object.values(REALTIME_UNREPORTED_CLOSE_REASONS),
  REALTIME_LATE_REPORT_CLOSE_REASON,
];

/** Unreported sessions a key may hold in one period of a blocking budget. */
export const REALTIME_UNREPORTED_SESSION_LIMIT = 25;
/** The count from which a reservation answers with a warning. */
export const REALTIME_UNREPORTED_SESSION_WARNING = 20;
/** The furthest back sessions are counted, for a budget whose period never rolls over. */
const REALTIME_UNREPORTED_MAX_LOOKBACK_MS = 31 * 24 * 60 * 60_000;

/** Sessions counted against the limit: every one of the key's, or one end user's. */
export type RealtimeUnreportedWindow = { since: Instant; endUserId: string | null };

/** Whether this session's usage only ever comes from the client's own reports. */
export function isClientMeteredRealtimeSession({
  metering,
  kind,
}: {
  metering?: string | null | undefined;
  kind?: string | null | undefined;
}): boolean {
  return metering === "client" && !!kind && REALTIME_SETTLED_KINDS.includes(kind);
}

/** Whether a closed session still takes the usage nothing had reported when it closed. */
export function takesLateRealtimeReports({
  session,
}: {
  session: Pick<GatewayRealtimeSession, "status" | "closeReason">;
}): boolean {
  return (
    session.status === "CLOSED" &&
    session.closeReason !== null &&
    REALTIME_REPORTABLE_CLOSE_REASONS.includes(session.closeReason)
  );
}

/**
 * What the blocking budgets on a reservation count: the whole key from the earliest of their
 * periods, and one end user from the earliest of the per-end-user ones. Empty holds it to none.
 */
export function realtimeUnreportedWindows({
  budgets,
  providerKey,
  endUserId,
  bucketResets = [],
  now,
}: {
  budgets: readonly GatewayResolvedBudget[];
  providerKey: string;
  endUserId: string | null;
  /** When one end user's own spend was last reset, which their budget's period does not say. */
  bucketResets?: readonly {
    budgetId: string;
    bucketScopeId: string;
    periodStartedAt: Instant | null;
  }[];
  now: Instant;
}): RealtimeUnreportedWindow[] {
  const floorMs = now.epochMilliseconds - REALTIME_UNREPORTED_MAX_LOOKBACK_MS;
  const earliest = new Map<string | null, number>();
  const resetMs = new Map(
    bucketResets.map((reset) => [
      `${reset.budgetId}:${reset.bucketScopeId}`,
      reset.periodStartedAt?.epochMilliseconds ?? 0,
    ]),
  );
  for (const { budget, bucketScopeId } of budgets) {
    if (budget.onBreach !== "BLOCK" || !budgetAppliesToProvider(budget, providerKey)) continue;
    const countsFor = budget.scopeType === "ATTRIBUTED_USER" ? endUserId : null;
    const startedMs = effectiveBudgetPeriod(budget, now).currentPeriodStartedAt.epochMilliseconds;
    const sinceMs = Math.max(floorMs, startedMs, resetMs.get(`${budget.id}:${bucketScopeId}`) ?? 0);
    earliest.set(countsFor, Math.min(earliest.get(countsFor) ?? sinceMs, sinceMs));
  }

  return [...earliest].map(([countsFor, sinceMs]) => ({
    since: Temporal.Instant.fromEpochMilliseconds(sinceMs),
    endUserId: countsFor,
  }));
}
