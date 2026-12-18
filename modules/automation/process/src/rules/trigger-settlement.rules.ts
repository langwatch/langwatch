import { createHash } from "node:crypto";

import {
  computeScheduledFor,
  type TriggerMatchRecordedEventData,
} from "@langwatch/automation-contract";
import { Temporal } from "@langwatch/time";

import {
  MAX_PENDING_MATCHES,
  PERSIST_PAGE_MAX,
  type OverflowFlush,
  type PersistPage,
  type SettlementState,
} from "./trigger-settlement-state.rules.ts";

function pendingDueTimes(state: SettlementState): number[] {
  return Object.values(state.pendingMatches).map((match) => match.dispatchDueAt);
}

export function settleWindowBucket({
  occurredAt,
  traceDebounceMs,
}: {
  occurredAt: number;
  traceDebounceMs: number;
}): string {
  const bucketIndex = Math.floor(occurredAt / Math.max(traceDebounceMs, 1));
  return `${traceDebounceMs}-${bucketIndex}`;
}

export function addPending(
  previousState: SettlementState,
  view: TriggerMatchRecordedEventData,
  at: number,
): { state: SettlementState; flushed: OverflowFlush[]; nextBoundary: number | null } {
  const settleDueAt = at + view.traceDebounceMs;
  const dispatchDueAt = computeScheduledFor({
    action: view.action,
    cadence: view.notificationCadence,
    now: Temporal.Instant.fromEpochMilliseconds(settleDueAt),
  }).epochMilliseconds;
  // A trace the micro-batch matched stays confirmed when another match of it lands in the window.
  const isConfirmed =
    view.confirmedBy === "microbatch" ||
    previousState.pendingMatches[view.traceId]?.confirmedBy === "microbatch";
  const pendingMatches = {
    ...previousState.pendingMatches,
    [view.traceId]: {
      settleDueAt,
      dispatchDueAt,
      actionClass: view.actionClass,
      settleWindowBucket: settleWindowBucket({
        occurredAt: at,
        traceDebounceMs: view.traceDebounceMs,
      }),
      ...(isConfirmed ? { confirmedBy: "microbatch" as const } : {}),
    },
  };
  const flushed: OverflowFlush[] = [];
  const traceIds = Object.keys(pendingMatches);
  if (traceIds.length > MAX_PENDING_MATCHES) {
    const oldestFirst = traceIds.toSorted(
      (left, right) => pendingMatches[left]!.settleDueAt - pendingMatches[right]!.settleDueAt,
    );
    for (const traceId of oldestFirst.slice(0, traceIds.length - MAX_PENDING_MATCHES)) {
      flushed.push({ traceId, match: pendingMatches[traceId]! });
      delete pendingMatches[traceId];
    }
  }
  const state = {
    pendingMatches,
    overflowFlushed: previousState.overflowFlushed + flushed.length,
  };
  const dueTimes = pendingDueTimes(state);
  return { state, flushed, nextBoundary: dueTimes.length === 0 ? null : Math.min(...dueTimes) };
}

/** The traces the micro-batch matched, sorted; no field when none, so payloads stay as before. */
export function confirmedTraceIdsField(
  matches: readonly { traceId: string; confirmedBy?: "microbatch" }[],
): { confirmedTraceIds?: string[] } {
  const confirmed = matches
    .filter((match) => match.confirmedBy === "microbatch")
    .map((match) => match.traceId)
    .toSorted(compareByteOrder);
  return confirmed.length > 0 ? { confirmedTraceIds: confirmed } : {};
}

export function digestBatchKey(traceIds: readonly string[]): string {
  return createHash("sha256").update(traceIds.join("\0")).digest("hex").slice(0, 16);
}

/**
 * Chunks settled persist matches into deterministic pages: sorted by
 * traceId, sliced by PERSIST_PAGE_MAX -- the sort is what guarantees
 * byte-identical page keys on retry, regardless of insertion order.
 */
export function pagePersistMatches({
  matches,
}: {
  matches: { traceId: string; settleWindowBucket: string; confirmedBy?: "microbatch" }[];
}): PersistPage[] {
  // Byte order, not localeCompare: the page key must never depend on the
  // process locale or ICU version.
  const sorted = [...matches].toSorted((left, right) =>
    compareByteOrder(left.traceId, right.traceId),
  );
  const pages: PersistPage[] = [];
  for (let start = 0; start < sorted.length; start += PERSIST_PAGE_MAX) {
    const page = sorted.slice(start, start + PERSIST_PAGE_MAX);
    pages.push({
      traceIds: page.map((match) => match.traceId),
      pageKey: digestBatchKey(page.map((match) => `${match.traceId}@${match.settleWindowBucket}`)),
      ...confirmedTraceIdsField(page),
    });
  }
  return pages;
}

export function drainDue(
  state: SettlementState,
  at: number,
): {
  state: SettlementState;
  boundaries: { key: number; traceIds: string[]; confirmedTraceIds?: string[] }[];
  persistPages: PersistPage[];
  nextBoundary: number | null;
} {
  const remaining: SettlementState["pendingMatches"] = {};
  const notifyByBoundary = new Map<number, { traceId: string; confirmedBy?: "microbatch" }[]>();
  const settledMatches: {
    traceId: string;
    settleWindowBucket: string;
    confirmedBy?: "microbatch";
  }[] = [];
  for (const [traceId, match] of Object.entries(state.pendingMatches)) {
    if (match.dispatchDueAt > at) {
      remaining[traceId] = match;
      continue;
    }
    const confirmed = match.confirmedBy ? { confirmedBy: match.confirmedBy } : {};
    if (match.actionClass === "persist") {
      settledMatches.push({
        traceId,
        settleWindowBucket: match.settleWindowBucket,
        ...confirmed,
      });
      continue;
    }
    const matches = notifyByBoundary.get(match.dispatchDueAt) ?? [];
    matches.push({ traceId, ...confirmed });
    notifyByBoundary.set(match.dispatchDueAt, matches);
  }
  const nextState = { ...state, pendingMatches: remaining };
  const remainingDue = pendingDueTimes(nextState);
  return {
    state: nextState,
    boundaries: Array.from(notifyByBoundary, ([key, matches]) => {
      return {
        key,
        traceIds: matches.map((match) => match.traceId).toSorted(),
        ...confirmedTraceIdsField(matches),
      };
    }),
    persistPages: pagePersistMatches({ matches: settledMatches }),
    nextBoundary: remainingDue.length === 0 ? null : Math.min(...remainingDue),
  };
}

function compareByteOrder(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
