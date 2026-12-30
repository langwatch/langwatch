/**
 * @see ADR-097
 * How a realtime voice session's usage reports are named and summed. Each report is its own
 * spend record, so budgets see a call's spend while it runs.
 */
import type { SpendUsage } from "@langwatch/gateway-contract";

import { EMPTY_SPEND_USAGE } from "./gateway-spend-projection.rules.ts";

/** The request type a usage report's spend record carries. */
export const REALTIME_REPORT_REQUEST_TYPE = "realtime_response";
/**
 * The model of transcription usage that named none. No rate covers it, so the record keeps its
 * quantities and says it is unpriced rather than taking the voice model's price.
 */
export const REALTIME_UNNAMED_TRANSCRIPTION_MODEL = "transcription-model-not-named";
/** The longest a sanitised report key may be. */
const REALTIME_REPORT_KEY_MAX_LENGTH = 128;
/** The report key of a closing report that named none. */
export const REALTIME_FINAL_REPORT_KEY = "final";
/** The report key of a late session total; the dot keeps it apart from every client's key. */
export const REALTIME_LATE_TOTAL_REPORT_KEY = "session.total";
/** Sessions settled per reconcile tick. */
export const REALTIME_SETTLEMENT_BATCH_SIZE = 25;
/** How recent a report must be for the budget ledger to possibly not hold its debit yet. */
export const REALTIME_LEDGER_LAG_MS = 60_000;
/**
 * How long a usage report waits on the budget read before it answers unknown. The gateway
 * gives the whole report 3 s, so the read leaves room for the writes around it.
 */
export const REALTIME_BUDGET_READ_TIMEOUT_MS = 1_000;
/** The kinds a session past its window is settled for; any other waits on its vendor report. */
export const REALTIME_SETTLED_KINDS: readonly string[] = [
  "realtime",
  "live",
  "tts_socket",
  "stt_socket",
  "stt_batch",
];

/** How long a gateway-held session may go without a report before it counts as orphaned. */
export const REALTIME_ORPHAN_SILENCE_MS = 3 * 60_000;

/** A report key as it is stored and joined into a spend record id; empty when nothing is left. */
export function sanitiseRealtimeReportKey({ reportKey }: { reportKey: string }): string {
  return reportKey.replace(/[^A-Za-z0-9_-]/g, "").slice(0, REALTIME_REPORT_KEY_MAX_LENGTH);
}

/** The spend record one report is confirmed on. */
export function realtimeReportSpendRecordId({
  sessionId,
  reportKey,
}: {
  sessionId: string;
  reportKey: string;
}): string {
  return `${sessionId}.${reportKey}`;
}

/** Every quantity of a usage, defaulted, in a fixed order. */
function quantityKeys(): (keyof SpendUsage)[] {
  return Object.keys(EMPTY_SPEND_USAGE) as (keyof SpendUsage)[];
}

/** Whether a usage measured nothing at all. */
export function isEmptyRealtimeUsage({ usage }: { usage: Partial<SpendUsage> }): boolean {
  return quantityKeys().every((key) => (usage[key] ?? 0) === 0);
}

/** The quantities of several usages added together. */
export function sumRealtimeUsage({
  usages,
}: {
  usages: readonly Partial<SpendUsage>[];
}): SpendUsage {
  const total: SpendUsage = { ...EMPTY_SPEND_USAGE };
  for (const usage of usages) {
    for (const key of quantityKeys()) total[key] += usage[key] ?? 0;
  }

  return total;
}

/** What a session total still owes once its reports are taken out, never below zero. */
export function remainingRealtimeUsage({
  total,
  reported,
}: {
  total: Partial<SpendUsage>;
  reported: SpendUsage;
}): SpendUsage {
  const remainder: SpendUsage = { ...EMPTY_SPEND_USAGE };
  for (const key of quantityKeys()) {
    remainder[key] = Math.max(0, (total[key] ?? 0) - reported[key]);
  }

  return remainder;
}
