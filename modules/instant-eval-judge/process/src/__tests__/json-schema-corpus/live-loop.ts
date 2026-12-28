/**
 * Sends the planned calls one at a time, and stops before any call whose worst case would carry
 * the spend past the cap.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import {
  type InstantEvalJudgeRoutePricing,
  NANO_USD_PER_USD,
} from "@langwatch/instant-eval-judge-contract";

import { instantEvalJudgeCallCostOf } from "../../rules/instant-eval-judge-route-cost.rules.ts";
import type { LiveCall, LiveSendResult } from "./live-call.ts";

const toUsd = (nanoUsd: number): number => nanoUsd / NANO_USD_PER_USD;

interface LiveRow {
  readonly fixtureId: string;
  readonly backend: string;
  readonly role: LiveCall["role"];
  readonly conforms: boolean;
  /** Reported, never failed: a model may answer differently twice. */
  readonly sameVerdict: boolean | "n/a";
  readonly costUsd: number;
}

export type LiveReport =
  | Readonly<{ outcome: "completed"; rows: readonly LiveRow[]; spentUsd: number }>
  | Readonly<{ outcome: "stopped"; rows: readonly LiveRow[]; spentUsd: number; before: LiveCall }>;

export async function runLiveCalls({
  calls,
  capUsd,
  pricing,
  send,
}: {
  calls: readonly LiveCall[];
  capUsd: number;
  pricing: InstantEvalJudgeRoutePricing;
  send: (call: LiveCall) => Promise<LiveSendResult>;
}): Promise<LiveReport> {
  const capNano = capUsd * NANO_USD_PER_USD;
  const verdicts = new Map<string, boolean | string>();
  const rows: LiveRow[] = [];
  let spentNano = 0;
  for (const call of calls) {
    if (spentNano + call.worstNanoUsd > capNano) {
      return { outcome: "stopped", rows, spentUsd: toUsd(spentNano), before: call };
    }
    const result = await sendSafely({ send, call });
    const cost = costOf({ call, result, pricing });
    spentNano += cost;
    const key = `${call.fixtureId}|${call.backend}`;
    const earlier = call.role === "direct" ? verdicts.get(key) : undefined;
    if (call.role === "schema" && result.verdict !== undefined) verdicts.set(key, result.verdict);
    const isSame = earlier !== undefined && result.verdict !== undefined;
    const sameVerdict = isSame ? earlier === result.verdict : "n/a";
    rows.push(rowOf({ call, result, cost, sameVerdict }));
  }
  return { outcome: "completed", rows, spentUsd: toUsd(spentNano) };
}

/** A send that throws is a failed call with unread usage, so the worst case is charged. */
async function sendSafely({
  send,
  call,
}: {
  send: (call: LiveCall) => Promise<LiveSendResult>;
  call: LiveCall;
}): Promise<LiveSendResult> {
  try {
    return await send(call);
  } catch {
    return { conforms: false };
  }
}

/** What a call reported, or its whole worst case when a priced count was not read. */
function costOf({
  call,
  result,
  pricing,
}: {
  call: LiveCall;
  result: LiveSendResult;
  pricing: InstantEvalJudgeRoutePricing;
}): number {
  const { backend, worstNanoUsd } = call;
  const { inputTokens = 0, outputTokens } = result.usage ?? {};
  const price = pricing.backends[backend];
  const isOutputPriced = [price, price?.longContext].some(
    (rates) => (rates?.usdPerMillionOutputTokens ?? 0) > 0,
  );
  if (inputTokens === 0 || (outputTokens === undefined && isOutputPriced)) return worstNanoUsd;
  const cost = instantEvalJudgeCallCostOf({
    backend,
    inputTokens,
    outputTokens: outputTokens ?? 0,
    pricing,
  });
  return cost.outcome === "priced" ? cost.costNanoUsd : worstNanoUsd;
}

function rowOf({
  call,
  result,
  cost,
  sameVerdict,
}: {
  call: LiveCall;
  result: LiveSendResult;
  cost: number;
  sameVerdict: boolean | "n/a";
}): LiveRow {
  return {
    fixtureId: call.fixtureId,
    backend: call.backend,
    role: call.role,
    conforms: result.conforms,
    sameVerdict,
    costUsd: toUsd(cost),
  };
}
