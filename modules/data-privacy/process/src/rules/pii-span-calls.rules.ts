import { PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS } from "@langwatch/data-privacy-contract/pii-redaction-spend";

import { batchCharactersOf } from "./pii-redaction-model.rules.ts";
import { piiRedactionCostNanoUsd } from "./pii-redaction-spend.rules.ts";

/**
 * Groups spans' texts into analysis calls, in order: a span joins the open call while the call
 * stays within one model call's characters, and a longer span goes alone, as it always did. A span
 * is never cut across calls, and a span with nothing to send makes no call.
 */
export function spanCallsOf<Sent extends { item: { text: string } }>(
  spans: readonly (readonly Sent[])[],
  maxCharacters: number = PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS,
): Sent[][] {
  const calls: Sent[][] = [];
  let open: Sent[] = [];
  let openCharacters = 0;
  for (const span of spans) {
    if (span.length === 0) continue;
    const characters = batchCharactersOf(span.map(({ item }) => item.text));
    if (open.length > 0 && openCharacters + characters > maxCharacters) {
      calls.push(open);
      open = [];
      openCharacters = 0;
    }
    open.push(...span);
    openCharacters += characters;
  }
  if (open.length > 0) calls.push(open);
  return calls;
}

/** The batch's analysis calls; `together` makes one, so a name found in one span hides in all. */
export function analysisCallsOf<Sent extends { item: { text: string } }>({
  spans,
  together,
}: {
  spans: readonly (readonly Sent[])[];
  together: boolean;
}): Sent[][] {
  if (!together) return spanCallsOf(spans);
  const all = spans.flat();
  return all.length === 0 ? [] : [all];
}

/**
 * What one answered call is priced as: the whole batch under its record key, or, when the call
 * held several records' texts, each record's texts alone under its own key, so a record is priced
 * exactly as if it had been sent by itself. Our cost, fee included, is shared by characters.
 */
export function spendRecordsOf({
  input,
  callDurationsMs,
}: {
  input: Readonly<{
    texts: readonly string[];
    recordKey?: string | undefined;
    recordKeys?: readonly string[] | undefined;
  }>;
  callDurationsMs: readonly number[];
}): {
  texts: string[];
  recordKey?: string | undefined;
  callDurationsMs: number[];
  costNanoUsd?: number;
}[] {
  const { texts, recordKeys } = input;
  if (!recordKeys || recordKeys.length === 0 || recordKeys.length !== texts.length) {
    return [
      { texts: [...texts], recordKey: input.recordKey, callDurationsMs: [...callDurationsMs] },
    ];
  }
  const byRecord = new Map<string, string[]>();
  texts.forEach((text, i) => {
    const key = recordKeys[i] ?? "";
    byRecord.set(key, [...(byRecord.get(key) ?? []), text]);
  });
  const total = batchCharactersOf(texts);
  const callCost = callDurationsMs.reduce(
    (sum, durationMs) => sum + piiRedactionCostNanoUsd({ durationMs }),
    0,
  );
  const records = [...byRecord];
  let left = callCost;
  // Each record's whole nano-USD of the call; the last takes the rounding, so they add up to it.
  return records.map(([recordKey, recordTexts], i) => {
    const share = total === 0 ? 1 / records.length : batchCharactersOf(recordTexts) / total;
    const costNanoUsd = i === records.length - 1 ? left : Math.floor(callCost * share);
    left -= costNanoUsd;
    return { texts: recordTexts, recordKey, callDurationsMs: [...callDurationsMs], costNanoUsd };
  });
}

/**
 * Splits spans into rounds where each trace and span appears once, in order: a span delivered
 * twice in one batch is redacted twice, each time alone, so its request id stays its own.
 */
export function spanRoundsOf<Each extends { span: { traceId: string; spanId: string } }>(
  spans: readonly Each[],
): Each[][] {
  const rounds: Each[][] = [];
  const seen = new Map<string, number>();
  for (const each of spans) {
    const key = `${each.span.traceId}:${each.span.spanId}`;
    const round = seen.get(key) ?? 0;
    seen.set(key, round + 1);
    (rounds[round] ??= []).push(each);
  }
  return rounds;
}

/**
 * The redaction passes for a batch of spans: by round (`spanRoundsOf`), then by level, so a pass
 * holds each span once and spans of one level share their calls.
 */
export function spanGroupsOf<
  Each extends { span: { traceId: string; spanId: string }; piiRedactionLevel: string },
>(spans: readonly Each[]): { spans: Each[]; piiRedactionLevel: Each["piiRedactionLevel"] }[] {
  return spanRoundsOf(spans).flatMap((round) => {
    const byLevel = new Map<Each["piiRedactionLevel"], Each[]>();
    for (const each of round) {
      byLevel.set(each.piiRedactionLevel, [...(byLevel.get(each.piiRedactionLevel) ?? []), each]);
    }
    return [...byLevel].map(([piiRedactionLevel, group]) => ({ spans: group, piiRedactionLevel }));
  });
}
