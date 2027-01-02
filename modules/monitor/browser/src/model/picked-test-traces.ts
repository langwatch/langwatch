/**
 * Traces picked by hand for Test it: the window that holds them, and what the panel says of them.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import {
  liveWindowLeadMsOf,
  ONLINE_EVALUATION_TEST_MAX_DAYS,
  type OnlineEvaluationTestWindow,
} from "@langwatch/evaluation-contract";
import { nowEpochMs, Temporal } from "@langwatch/time";
import type { PickedTrace } from "@langwatch/trace-client";

import { testCostWordsOf, type TestEstimate } from "./online-evaluation-test-range.ts";

/** Room after the last picked trace, whose own spans end later. */
const ROOM_MS = 60 * 60 * 1000;
const LONGEST_MS = ONLINE_EVALUATION_TEST_MAX_DAYS * 24 * 60 * 60 * 1000;

/**
 * The range that holds the picked traces, no longer than one a test may read. It starts as far
 * before the first one as a live check reads, so an average or a count sees the same rows. A
 * conversation is in a range by its last trace, which may be later than the one picked.
 */
export function pickedWindowOf({
  picked,
  isConversation,
  now = nowEpochMs(),
}: {
  picked: readonly PickedTrace[];
  isConversation: boolean;
  now?: number;
}): OnlineEvaluationTestWindow {
  const times = picked.map((trace) => trace.occurredAtMs);
  const to = isConversation ? now : Math.min(Math.max(...times) + ROOM_MS, now);
  const lead = liveWindowLeadMsOf({ isConversation });
  const from = Math.max(Math.min(...times) - lead, to - LONGEST_MS);
  return { from: isoOf(from), to: isoOf(Math.max(to, from + 1)) };
}

function isoOf(ms: number): string {
  return Temporal.Instant.fromEpochMilliseconds(ms).toString();
}

/** How many rows the picked traces make: one each, or one for each of their conversations. */
export function pickedRowCountOf({
  picked,
  isConversation,
}: {
  picked: readonly PickedTrace[];
  isConversation: boolean;
}): number {
  if (!isConversation) return picked.length;
  return new Set(picked.flatMap((trace) => trace.conversationId ?? [])).size;
}

/** "Your 3 traces", or the conversations they are part of. */
export function pickedTitleOf({ count, noun }: { count: number; noun: string }): string {
  return count === 1 ? `Your ${noun.replace(/s$/, "")}` : `Your ${count} ${noun}`;
}

/** The line under the picked traces' title: what judging them costs. */
export function pickedPlanLineOf({
  listed,
  estimate,
}: {
  listed: number;
  estimate: TestEstimate;
}): string {
  if (listed === 0) return "";
  const cost = testCostWordsOf({ count: listed, costPerCallUsd: estimate.costPerCallUsd });
  if (cost !== "") return `${cost} to run`;
  return estimate.isUnpriced ? "Each call is billed as a test" : "";
}

/** Which of the picked traces are not in the list, and why where that is known. */
export function pickedLeftOutOf({
  picked,
  listed,
  isConversation,
}: {
  picked: readonly PickedTrace[];
  /** How many rows were read; undefined while they are. */
  listed: number | undefined;
  isConversation: boolean;
}): string | undefined {
  const loose = isConversation ? picked.filter((trace) => !trace.conversationId).length : 0;
  if (loose > 0) {
    if (loose === picked.length) {
      return "These traces have no conversation id, so there is no conversation to judge.";
    }
    return loose === 1
      ? "1 of these traces has no conversation id and is left out."
      : `${loose} of these traces have no conversation id and are left out.`;
  }
  const missing = pickedRowCountOf({ picked, isConversation }) - (listed ?? Infinity);
  if (missing <= 0) return undefined;
  const reasons = `deleted, older than ${ONLINE_EVALUATION_TEST_MAX_DAYS} days or than the project keeps traces, or left out by the query's LIMIT`;
  return missing === 1
    ? `1 of them could not be read. It may be ${reasons}.`
    : `${missing} of them could not be read. They may be ${reasons}.`;
}
