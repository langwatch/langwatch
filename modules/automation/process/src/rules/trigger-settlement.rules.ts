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

/** How long after its window closes a match waits, so the window's last result can be read. */
const LAST_RESULT_READABLE_MS = 5_000;

/**
 * When a match may settle: its debounce after it matched, and never before the last result of
 * its window can be read, since a later match of that window is dropped as a repeat of it.
 */
export function settleDueAtOf({
  matchedAt,
  traceDebounceMs,
}: {
  matchedAt: number;
  traceDebounceMs: number;
}): number {
  const debounced = matchedAt + traceDebounceMs;
  if (traceDebounceMs <= 0) return debounced;
  const windowClosesAt = (Math.floor(matchedAt / traceDebounceMs) + 1) * traceDebounceMs;
  return Math.max(debounced, windowClosesAt + LAST_RESULT_READABLE_MS);
}

export function addPending(
  previousState: SettlementState,
  view: TriggerMatchRecordedEventData,
  at: number,
): { state: SettlementState; flushed: OverflowFlush[]; nextBoundary: number | null } {
  const settleDueAt = settleDueAtOf({ matchedAt: at, traceDebounceMs: view.traceDebounceMs });
  const dispatchDueAt = computeScheduledFor({
    action: view.action,
    cadence: view.notificationCadence,
    now: Temporal.Instant.fromEpochMilliseconds(settleDueAt),
  }).epochMilliseconds;
  // A trace the micro-batch matched stays confirmed when another match of it lands in the window.
  const isConfirmed =
    view.confirmedBy === "microbatch" ||
    previousState.pendingMatches[view.traceId]?.confirmedBy === "microbatch";
  const checkedQuery =
    view.checkedQuery ?? previousState.pendingMatches[view.traceId]?.checkedQuery;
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
      ...(checkedQuery ? { checkedQuery } : {}),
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

type SettledMatch = { traceId: string; confirmedBy?: "microbatch"; checkedQuery?: string };

/** A pending match as it leaves the pending set: its trace with its marks, only when set. */
export function settledMatchOf(input: {
  traceId: string;
  match: { confirmedBy?: "microbatch"; checkedQuery?: string };
}): SettledMatch {
  const { traceId, match } = input;
  return {
    traceId,
    ...(match.confirmedBy ? { confirmedBy: match.confirmedBy } : {}),
    ...(match.checkedQuery ? { checkedQuery: match.checkedQuery } : {}),
  };
}

/** The digest a match records of the trigger query it was checked against. */
export function triggerQueryDigest(query: string): string {
  return createHash("sha256").update(query).digest("hex").slice(0, 16);
}

/** The micro-batch's traces and each trace's checked query; no field when none. */
export function confirmedTraceIdsField(matches: readonly SettledMatch[]): {
  confirmedTraceIds?: string[];
  checkedQueries?: Record<string, string>;
} {
  const confirmed = matches
    .filter((match) => match.confirmedBy === "microbatch")
    .map((match) => match.traceId)
    .toSorted(compareByteOrder);
  const checked = matches.flatMap(({ traceId, checkedQuery }) =>
    checkedQuery ? [[traceId, checkedQuery] as const] : [],
  );
  return {
    ...(confirmed.length > 0 ? { confirmedTraceIds: confirmed } : {}),
    ...(checked.length > 0 ? { checkedQueries: Object.fromEntries(checked) } : {}),
  };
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
  matches: (SettledMatch & { settleWindowBucket: string })[];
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
  boundaries: {
    key: number;
    traceIds: string[];
    confirmedTraceIds?: string[];
    checkedQueries?: Record<string, string>;
  }[];
  persistPages: PersistPage[];
  nextBoundary: number | null;
} {
  const remaining: SettlementState["pendingMatches"] = {};
  const notifyByBoundary = new Map<number, SettledMatch[]>();
  const settledMatches: (SettledMatch & { settleWindowBucket: string })[] = [];
  for (const [traceId, match] of Object.entries(state.pendingMatches)) {
    if (match.dispatchDueAt > at) {
      remaining[traceId] = match;
      continue;
    }
    const settled = settledMatchOf({ traceId, match });
    if (match.actionClass === "persist") {
      settledMatches.push({ ...settled, settleWindowBucket: match.settleWindowBucket });
      continue;
    }
    const matches = notifyByBoundary.get(match.dispatchDueAt) ?? [];
    matches.push(settled);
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
