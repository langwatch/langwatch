// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Credits pay billable spend rows, oldest usable purchase first, recomputed on every read: no
 * draws table (ADR-250 decision 4). Money is integer nano-USD, times epoch milliseconds.
 * Spec: enterprise/modules/billing/specs/credits.feature.
 */
import { PII_REDACTION_REQUEST_TYPE } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import {
  type CreditPurchaseStatus,
  NANO_USD_PER_CENT,
} from "@langwatch/enterprise-billing-contract";

import type { CreditPurchaseRecord } from "../repositories/credit-purchase.repository.ts";

const DAY_MS = 86_400_000;

/** A purchase as allocation reads it. */
export type CreditAllocationPurchase = Readonly<{
  id: string;
  purchasedAtMs: number;
  expiresAtMs: number;
  amountNanoUsd: number;
  /** Each dispute as [fromMs, untilMs): untilMs null while it stops the credit (decision 18). */
  disputes: readonly CreditDisputeInterval[];
  refundedAtMs: number | null;
}>;

/** One dispute's stretch, in epoch milliseconds. */
export type CreditDisputeInterval = Readonly<{ fromMs: number; untilMs: number | null }>;

/**
 * One billable spend row: a priced, confirmed `pii_redaction` request after the acceptance, or a
 * `langwatch_models` call (ADR-252). `requestType` absent reads as any type.
 */
export type CreditSpendRow = Readonly<{
  requestId: string;
  occurredAtMs: number;
  costNanoUsd: number;
  requestType?: string;
}>;

/** What allocation answers: credit paid per request id, and what each purchase has left. */
export type CreditAllocation = Readonly<{
  perRow: ReadonlyMap<string, number>;
  remainingNanoUsdByPurchase: ReadonlyMap<string, number>;
}>;

export function creditAllocationPurchaseOf(record: CreditPurchaseRecord): CreditAllocationPurchase {
  return {
    id: record.id,
    purchasedAtMs: record.purchasedAt.epochMilliseconds,
    expiresAtMs: record.expiresAt.epochMilliseconds,
    amountNanoUsd: record.amountUsdCents * NANO_USD_PER_CENT,
    disputes: [
      ...(record.disputedAt
        ? [
            {
              fromMs: record.disputedAt.epochMilliseconds,
              untilMs: record.keptAt?.epochMilliseconds ?? null,
            },
          ]
        : []),
      ...record.disputes.map(({ disputedAt, keptAt }) => ({
        fromMs: disputedAt.epochMilliseconds,
        untilMs: keptAt?.epochMilliseconds ?? null,
      })),
    ],
    refundedAtMs: record.refundedAt?.epochMilliseconds ?? null,
  };
}

/**
 * Whether a purchase may pay for spend at `atMs`: inside [purchasedAt, expiresAt), inside none of
 * its disputes [disputedAt, keptAt), and never from a refund on. A won dispute is never back-dated.
 */
export function isCreditUsableAt({
  purchase,
  atMs,
}: {
  purchase: CreditAllocationPurchase;
  atMs: number;
}): boolean {
  if (atMs < purchase.purchasedAtMs || atMs >= purchase.expiresAtMs) return false;
  if (purchase.refundedAtMs !== null && atMs >= purchase.refundedAtMs) return false;
  return !isDisputedAt({ purchase, atMs });
}

/** Whether any of the purchase's disputes holds `atMs`. */
function isDisputedAt({
  purchase,
  atMs,
}: {
  purchase: CreditAllocationPurchase;
  atMs: number;
}): boolean {
  return purchase.disputes.some(
    ({ fromMs, untilMs }) => atMs >= fromMs && (untilMs === null || atMs < untilMs),
  );
}

/** Plain code-unit order, so the answer never depends on a locale. */
function compareIds(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

const oldestFirst = (purchases: readonly CreditAllocationPurchase[]) =>
  purchases.toSorted((a, b) => a.purchasedAtMs - b.purchasedAtMs || compareIds(a.id, b.id));

/**
 * Rows in (occurredAt, request id) order each take from the oldest usable purchase with money
 * left, then the next. What credits cannot cover is not credit-paid: the bill takes it for a
 * usage-billed organisation, and it is absorbed for the rest (decision 9).
 */
export function allocateCredits({
  purchases,
  rows,
}: {
  purchases: readonly CreditAllocationPurchase[];
  rows: readonly CreditSpendRow[];
}): CreditAllocation {
  const ordered = oldestFirst(purchases);
  const remaining = new Map(ordered.map(({ id, amountNanoUsd }) => [id, amountNanoUsd]));
  const perRow = new Map<string, number>();
  const inOrder = rows.toSorted(
    (a, b) =>
      a.occurredAtMs - b.occurredAtMs ||
      compareIds(a.requestId, b.requestId) ||
      a.costNanoUsd - b.costNanoUsd,
  );
  for (const row of inOrder) {
    let owed = Math.max(row.costNanoUsd, 0);
    let paid = 0;
    for (const purchase of ordered) {
      if (owed === 0) break;
      const left = remaining.get(purchase.id) ?? 0;
      if (left === 0 || !isCreditUsableAt({ purchase, atMs: row.occurredAtMs })) continue;
      const taken = Math.min(left, owed);
      remaining.set(purchase.id, left - taken);
      owed -= taken;
      paid += taken;
    }
    perRow.set(row.requestId, (perRow.get(row.requestId) ?? 0) + paid);
  }
  return { perRow, remainingNanoUsdByPurchase: remaining };
}

/**
 * Allocation over stretches only purchases and UTC day starts bound, whatever window asked
 * (ADR-252 v5): a read cut at a window's edge is summed back into its stretch-day, days are
 * allocated in time order, and inside one stretch-day Strict's sum pays before model calls'.
 */
export function allocateCreditsByStretch({
  purchases,
  rows,
}: {
  purchases: readonly CreditAllocationPurchase[];
  rows: readonly CreditSpendRow[];
}): CreditAllocation {
  const edgesMs = creditAllocationEdgesMs({ purchases, fromMs: NaN, toMs: NaN });
  const stretchOf = (atMs: number) => edgesMs.filter((edgeMs) => edgeMs <= atMs).length;
  const cuts = new Map<string, CreditSpendRow[]>();
  const stretchDayOf = new Map<string, string>();
  const stretchDayStartsMs = new Map<string, number>();
  for (const row of rows) {
    const stretchDay = `stretch-${stretchOf(row.occurredAtMs)}:${utcDayOf(row.occurredAtMs)}`;
    const rank = row.requestType === PII_REDACTION_REQUEST_TYPE ? 0 : 1;
    const key = `${stretchDay}:${rank}:${row.requestType ?? ""}`;
    cuts.set(key, [...(cuts.get(key) ?? []), row]);
    stretchDayOf.set(key, stretchDay);
    const startMs = stretchDayStartsMs.get(stretchDay) ?? row.occurredAtMs;
    stretchDayStartsMs.set(stretchDay, Math.min(startMs, row.occurredAtMs));
  }
  // Both meters' sums of a stretch-day share its first time, so the rank in the key orders them.
  const merged = [...cuts].map(([key, cut]) => ({
    requestId: key,
    occurredAtMs: stretchDayStartsMs.get(stretchDayOf.get(key) ?? "") ?? 0,
    costNanoUsd: cut.reduce((sum, { costNanoUsd }) => sum + Math.max(costNanoUsd, 0), 0),
    ...(cut[0]?.requestType === undefined ? {} : { requestType: cut[0].requestType }),
  }));
  const allocated = allocateCredits({ purchases, rows: merged });
  const perRow = new Map<string, number>();
  for (const [key, cut] of cuts) {
    let left = allocated.perRow.get(key) ?? 0;
    const oldestFirstCuts = cut.toSorted(
      (a, b) => a.occurredAtMs - b.occurredAtMs || compareIds(a.requestId, b.requestId),
    );
    for (const row of oldestFirstCuts) {
      const paid = Math.min(Math.max(row.costNanoUsd, 0), left);
      perRow.set(row.requestId, (perRow.get(row.requestId) ?? 0) + paid);
      left -= paid;
    }
  }
  return { perRow, remainingNanoUsdByPurchase: allocated.remainingNanoUsdByPurchase };
}

/** The UTC calendar day a time falls in, as its start in epoch milliseconds. */
function utcDayOf(atMs: number): number {
  return Math.floor(atMs / DAY_MS) * DAY_MS;
}

/** The balance at `atMs`: what purchases usable then have left. Never below zero. */
export function creditBalanceNanoUsdAt({
  purchases,
  remainingNanoUsdByPurchase,
  atMs,
}: {
  purchases: readonly CreditAllocationPurchase[];
  remainingNanoUsdByPurchase: ReadonlyMap<string, number>;
  atMs: number;
}): number {
  return purchases
    .filter((purchase) => isCreditUsableAt({ purchase, atMs }))
    .reduce((sum, { id }) => sum + Math.max(remainingNanoUsdByPurchase.get(id) ?? 0, 0), 0);
}

/** Where allocation starts reading rows, or `none` when no purchase could pay in the window. */
export type CreditRowsReadStart = { outcome: "none" } | { outcome: "from"; fromMs: number };

/**
 * Where allocation must start reading rows for [fromMs, toMs): the oldest purchase that could
 * pay there, then back through every older purchase still alive at that start, so a purchase's
 * earlier use is counted before a newer one pays. Each step moves to a strictly older purchase.
 */
export function creditRowsReadStart({
  purchases,
  fromMs,
  toMs,
}: {
  purchases: readonly CreditAllocationPurchase[];
  fromMs: number;
  toMs: number;
}): CreditRowsReadStart {
  const bought = purchases.filter(({ purchasedAtMs }) => purchasedAtMs < toMs);
  const paying = bought.filter(({ expiresAtMs }) => expiresAtMs > fromMs);
  if (paying.length === 0) return { outcome: "none" };
  let startMs = Math.min(...paying.map(({ purchasedAtMs }) => purchasedAtMs));
  for (let step = 0; step < bought.length; step++) {
    const older = bought.filter(
      ({ purchasedAtMs, expiresAtMs }) => purchasedAtMs < startMs && expiresAtMs > startMs,
    );
    if (older.length === 0) break;
    startMs = Math.min(...older.map(({ purchasedAtMs }) => purchasedAtMs));
  }
  return { outcome: "from", fromMs: startMs };
}

/**
 * The billable spend in [fromMs, toMs) and the part of it credits paid; with `requestType`, only
 * that type's rows, so each meter subtracts its own credit-paid part (ADR-252 decision 6).
 */
export function creditSpendInWindow({
  rows,
  perRow,
  fromMs,
  toMs,
  requestType,
}: {
  rows: readonly CreditSpendRow[];
  perRow: ReadonlyMap<string, number>;
  fromMs: number;
  toMs: number;
  requestType?: string;
}): { billableNanoUsd: number; creditPaidNanoUsd: number } {
  const inWindow = rows.filter(
    (row) =>
      row.occurredAtMs >= fromMs &&
      row.occurredAtMs < toMs &&
      (requestType === undefined || row.requestType === requestType),
  );
  const ids = new Set(inWindow.map(({ requestId }) => requestId));
  return {
    billableNanoUsd: inWindow.reduce((sum, { costNanoUsd }) => sum + Math.max(costNanoUsd, 0), 0),
    creditPaidNanoUsd: [...ids].reduce((sum, id) => sum + (perRow.get(id) ?? 0), 0),
  };
}

/**
 * A purchase as the screens show it at `atMs`: disputed (or refunded) first, then spent, then
 * past its 12 months, else active.
 */
export function creditPurchaseStatusAt({
  purchase,
  remainingNanoUsd,
  atMs,
}: {
  purchase: CreditAllocationPurchase;
  remainingNanoUsd: number;
  atMs: number;
}): CreditPurchaseStatus {
  const refunded = purchase.refundedAtMs !== null && atMs >= purchase.refundedAtMs;
  const disputed = isDisputedAt({ purchase, atMs });
  if (refunded) return "refunded";
  if (disputed) return "disputed";
  if (remainingNanoUsd <= 0) return "used";
  if (atMs >= purchase.expiresAtMs) return "expired";
  return "active";
}

/**
 * Every time allocation can change (a purchase starting, expiring or refunded, each dispute opening or won) and
 * the window's own edges: between two of them the usable purchases stay the same, so one sum
 * pays out exactly as its rows would one by one, and a window's share is whole stretches.
 */
export function creditAllocationEdgesMs({
  purchases,
  fromMs,
  toMs,
  splitsMs = [],
}: {
  purchases: readonly CreditAllocationPurchase[];
  fromMs: number;
  toMs: number;
  /** Other times a window inside the read starts or ends at. */
  splitsMs?: readonly number[];
}): number[] {
  const edges = purchases.flatMap((purchase) => [
    purchase.purchasedAtMs,
    purchase.expiresAtMs,
    ...purchase.disputes.flatMap(({ fromMs, untilMs }) => [fromMs, untilMs]),
    purchase.refundedAtMs,
  ]);
  return [...new Set([...edges, fromMs, toMs, ...splitsMs])]
    .filter((edge): edge is number => edge !== null && Number.isFinite(edge))
    .toSorted((a, b) => a - b);
}
