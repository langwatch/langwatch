/**
 * @see ADR-097
 * A session whose usage nothing reported: how it closes, and which of them a budget counts.
 * What nothing measured debits no budget, so the count is what a budget can say about it.
 */
import {
  budgetAppliesToProvider,
  effectiveBudgetPeriod,
  type GatewayRealtimeMetering,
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

/** Why a session closed by a usage report says it closed. */
export function realtimeCloseReason(source: GatewayRealtimeMetering | undefined): string {
  return source === "gateway" ? "usage reported by the gateway" : "usage reported by the client";
}

/** Why a session that had closed as unreported is closed after a report for it. */
export function lateRealtimeCloseReason({
  isClosing,
  source,
}: {
  isClosing: boolean;
  source: GatewayRealtimeMetering | undefined;
}): string {
  return isClosing ? realtimeCloseReason(source) : REALTIME_LATE_REPORT_CLOSE_REASON;
}

/** The count from which a reservation on a key with a blocking budget answers with a warning. */
export const REALTIME_UNREPORTED_SESSION_WARNING = 20;
/** The furthest back sessions are counted, for a budget whose period is longer. */
const REALTIME_UNREPORTED_MAX_LOOKBACK_MS = 31 * 24 * 60 * 60_000;

/** The key's sessions a budget sees: since when, and whose or whose provider's when it says so. */
export type RealtimeUnreportedWindow = {
  since: Instant;
  endUserId: string | null;
  modelProviderId: string | null;
};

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

/** Whether a session closed with its cost unknown and nothing settled since. */
export function isMarkedUnreportedRealtimeSession({
  session,
}: {
  session: Pick<GatewayRealtimeSession, "closeReason">;
}): boolean {
  const reasons: readonly (string | null)[] = Object.values(REALTIME_UNREPORTED_CLOSE_REASONS);

  return reasons.includes(session.closeReason);
}

/**
 * From when a budget counts unreported sessions: the start of its period, its own creation, or
 * the reset of the one bucket asked about, whichever came last. At most 31 days back.
 */
export function realtimeUnreportedSince({
  budget,
  bucketResetAt,
  now,
}: {
  budget: GatewayResolvedBudget["budget"];
  bucketResetAt?: Instant | null | undefined;
  now: Instant;
}): Instant {
  return Temporal.Instant.fromEpochMilliseconds(
    Math.max(
      now.epochMilliseconds - REALTIME_UNREPORTED_MAX_LOOKBACK_MS,
      effectiveBudgetPeriod(budget, now).currentPeriodStartedAt.epochMilliseconds,
      budget.createdAt.epochMilliseconds,
      bucketResetAt?.epochMilliseconds ?? 0,
    ),
  );
}

/** What each blocking budget on a reservation counts. Empty when none of them blocks. */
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
  const resets = new Map(
    bucketResets.map((reset) => [
      `${reset.budgetId}:${reset.bucketScopeId}`,
      reset.periodStartedAt,
    ]),
  );

  return budgets
    .filter(
      ({ budget }) => budget.onBreach === "BLOCK" && budgetAppliesToProvider(budget, providerKey),
    )
    .map(({ budget, bucketScopeId }) => ({
      since: realtimeUnreportedSince({
        budget,
        bucketResetAt: resets.get(`${budget.id}:${bucketScopeId}`),
        now,
      }),
      endUserId: budget.scopeType === "ATTRIBUTED_USER" ? endUserId : null,
      modelProviderId: budget.providerKey || null,
    }));
}
